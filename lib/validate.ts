import { normalizeAuthorKey } from "./author";
import { parsePermalink } from "./canonical";
import { mediaDedupeKey } from "./media";
import { removeSearchParams, safeHttpUrl, safeImageSrc } from "./url";
import {
  ACTION_LABELS,
  AUTH_CHROME_LABELS,
  LESS_LABELS,
  MORE_LABELS,
  PLACEHOLDER_AUTHOR_NAMES as SHARED_PLACEHOLDER_AUTHOR_NAMES,
  TRANSLATION_LABELS,
  escapeRegExp,
} from "./ui-vocab";
import type {
  Author,
  CapturedPost,
  CapturedProfile,
  IdQuality,
  LinkPreview,
  MediaRef,
  Platform,
  PollOption,
  PostContext,
  PostDraft,
  PostKind,
  PostStats,
  PostSubtype,
  ProfileDraft,
  QuotedRef,
  ReactionCount,
  Surface,
} from "./types";

export const MAX_TEXT_LENGTH = 12_000;
export const MAX_DESCRIPTION_LENGTH = 8_000;
export const MAX_MEDIA_PER_POST = 24;
export const MAX_TAGS = 40;
export const MAX_TAG_LENGTH = 32;
export const MAX_POSTS_PER_MESSAGE = 50;
export const MAX_IMPORT_POSTS = 100_000;
export const MAX_AUTHOR_LENGTH = 200;
export const MAX_LABEL_LENGTH = 200;
export const MAX_AD_SIGNALS = 8;
export const MAX_QUOTED_TEXT = 1_200;
export const MAX_QUOTE_DEPTH = 2;
/**
 * X (and other sites) can put a long scene description in an image alt. A
 * single post with 7 described images carried 3,522 characters of alt and the
 * live DOM up to ~12,787; the old 500-character cap silently truncated it.
 */
export const MAX_MEDIA_ALT_LENGTH = 20_000;
export const MAX_TOPICS = 20;
export const MAX_TOPIC_LENGTH = 64;
export const MAX_COAUTHORS = 5;
export const MAX_SOURCE_LENGTH = 80;
export const MAX_AUDIO_LENGTH = 120;
export const MAX_AUDIENCE_LENGTH = 40;
export const MAX_LOCATION_LENGTH = 40;
export const MAX_TRANSLATED_FROM_LENGTH = 40;
export const MAX_ARTICLE_TITLE_LENGTH = 300;
export const MAX_FLAIR_LENGTH = 120;
export const MAX_HEAT_LENGTH = 60;

/**
 * How much validate-on-import had to cut from a post to fit its size caps.
 * Every count is zero unless the archive value was over the cap: `text` and
 * `quotedText` are characters removed, the rest are entries removed.
 *
 * These are the caps whose silent truncation is reported so the import UI can
 * say the restored record is not a verbatim copy of the file.
 */
export interface ImportTrimReport {
  text: number;
  description: number;
  sourceText: number;
  media: number;
  tags: number;
  adSignals: number;
  quotedText: number;
  quotedMedia: number;
}

/** A fresh zeroed report. */
export function emptyImportTrimReport(): ImportTrimReport {
  return { text: 0, description: 0, sourceText: 0, media: 0, tags: 0, adSignals: 0, quotedText: 0, quotedMedia: 0 };
}

export function hasImportTrim(report: ImportTrimReport): boolean {
  return Object.values(report).some((count) => count > 0);
}

/** Add one post's trim counts into a running total. */
export function addImportTrim(target: ImportTrimReport, source: ImportTrimReport): void {
  target.text += source.text;
  target.description += source.description;
  target.sourceText += source.sourceText;
  target.media += source.media;
  target.tags += source.tags;
  target.adSignals += source.adSignals;
  target.quotedText += source.quotedText;
  target.quotedMedia += source.quotedMedia;
}

/** Archive entries for the IndexedDB `meta` store (local state, not posts). */
export const MAX_META_ENTRIES = 10_000;
export const MAX_META_KEY_LENGTH = 200;
export const MAX_META_VALUE_LENGTH = 100_000;

export interface MetaEntry {
  key: string;
  value: unknown;
}

/**
 * Validate one `meta` row from an archive. The meta store only ever holds
 * small local state (timestamps such as `maintenance:last` / `visit:*`, and
 * short arrays such as the ignored-duplicates list), never post content, so
 * reject oversized or non-JSON values instead of writing them back.
 */
export function normalizeMetaEntry(value: unknown): MetaEntry | null {
  const record = asRecord(value);
  if (!record || typeof record.key !== "string") return null;
  const key = record.key;
  if (!key || key.length > MAX_META_KEY_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(key)) return null;
  if (!Object.prototype.hasOwnProperty.call(record, "value")) return null;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(record.value);
  } catch {
    return null;
  }
  if (serialized === undefined || serialized.length > MAX_META_VALUE_LENGTH) return null;
  return { key, value: record.value };
}

/** Keep valid meta rows from an archive, last row wins for a repeated key. */
export function normalizeMetaEntries(value: unknown): MetaEntry[] {
  if (!Array.isArray(value)) return [];
  const byKey = new Map<string, MetaEntry>();
  for (const raw of value.slice(0, MAX_META_ENTRIES)) {
    const entry = normalizeMetaEntry(raw);
    if (entry) byKey.set(entry.key, entry);
  }
  return Array.from(byKey.values());
}

/* ------------------------------------------------------------------ */
/* Author identity guard                                               */
/* ------------------------------------------------------------------ */

/**
 * Names that mean "we do not know who wrote this". A record whose author is
 * listed here must never be allowed to rewrite the identity of a record whose
 * author is known — a detail page, a comment view or a login-wall re-render
 * can all come back with an empty author block.
 */
const PLACEHOLDER_AUTHOR_NAMES = new Set([
  ...SHARED_PLACEHOLDER_AUTHOR_NAMES.map((name) => name.normalize("NFKC").toLowerCase()),
  "n/a",
  "倍速",
  "...",
  "…",
]);

function identityField(value: string | undefined | null): string {
  return (value ?? "").normalize("NFKC").trim().toLowerCase().replace(/^@+/, "");
}

/** True when the display name is missing or a generic placeholder. */
export function isPlaceholderAuthorName(name: string | undefined | null): boolean {
  const key = identityField(name);
  return !key || PLACEHOLDER_AUTHOR_NAMES.has(key);
}

/** True when an author carries at least one identifying field. */
export function authorIsKnown(author: Pick<Author, "name" | "handle" | "id"> | null | undefined): boolean {
  if (!author) return false;
  if (!isPlaceholderAuthorName(author.name)) return true;
  if (identityField(author.handle) && identityField(author.handle) !== "unknown") return true;
  return identityField(author.id).length > 0;
}

/**
 * Compare the known identity fields of two authors. A conflict means the
 * records are about different people even if a feed handed both of them the
 * same external id. Missing fields never conflict; the caller merges those in
 * one direction only.
 */
export function authorsConflict(existing: Author, incoming: Author, platform?: Platform): boolean {
  if (!authorIsKnown(existing) || !authorIsKnown(incoming)) return false;
  const eHandle = identityField(existing.handle);
  const iHandle = identityField(incoming.handle);
  const eId = identityField(existing.id);
  const iId = identityField(incoming.id);
  const eNumeric = isNumericProfileId(eHandle) || isNumericProfileId(eId);
  const iNumeric = isNumericProfileId(iHandle) || isNumericProfileId(iId);
  // Facebook serves one page under both its vanity slug (e.g. `examplepage`) and
  // its numeric profile id (e.g. `<page-id>`). A capture from the reel
  // page can therefore carry the numeric form while the feed card carried the
  // vanity form. Same display name with exactly one numeric side is the same
  // author, not a conflict — otherwise the richer capture is diverted to a
  // `~dup~` alias and the canonical row keeps its stale, media-less state.
  // Two different numeric ids remain a real conflict even when the page
  // names match; the numeric id is a strong identity key, not a synonym.
  if (
    platform === "facebook" &&
    eNumeric !== iNumeric
  ) {
    const eName = identityField(existing.name);
    const iName = identityField(incoming.name);
    if (
      eName &&
      eName === iName &&
      !isPlaceholderAuthorName(existing.name) &&
      !isPlaceholderAuthorName(incoming.name)
    ) {
      return false;
    }
  }
  if (eHandle && iHandle) return eHandle !== iHandle;
  if (eId && iId) return eId !== iId;
  // With no shared strong key (handle or id), display names are all we have.
  const eName = identityField(existing.name);
  const iName = identityField(incoming.name);
  if (isPlaceholderAuthorName(existing.name) || isPlaceholderAuthorName(incoming.name)) return false;
  return eName !== iName;
}

function isNumericProfileId(value: string): boolean {
  return /^\d{5,}$/.test(value);
}

/* ------------------------------------------------------------------ */
/* Posted-time normalisation                                           */
/* ------------------------------------------------------------------ */

/** ISO-8601 date *with a time component*, e.g. `<ISO timestamp>`. */
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** True when a label is a raw machine timestamp rather than a human label. */
export function isRawIsoTimestamp(value: string | null | undefined): boolean {
  return typeof value === "string" && ISO_DATETIME.test(value.trim());
}

/**
 * Coerce what an adapter emitted into a numeric epoch-ms timestamp. Reddit
 * puts the raw `time[datetime]` ISO string in `postedLabel` (and some older
 * records put it in `postedAt`); a raw ISO string must never leak into the
 * archive as a label.
 */
export function parsePostedAt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{10,13}$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric)) return null;
    return trimmed.length <= 10 ? numeric * 1000 : numeric;
  }
  if (ISO_DATETIME.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function normalizePosted(
  rawAt: unknown,
  rawLabel: unknown,
): { postedAt: number | null; postedLabel: string | null } {
  const label = asString(rawLabel, MAX_LABEL_LENGTH).trim();
  const labelIsRawIso = label !== "" && isRawIsoTimestamp(label);
  const postedAt = parsePostedAt(rawAt) ?? (labelIsRawIso ? parsePostedAt(label) : null);
  // A raw ISO label adds nothing once postedAt is numeric: the UI and export
  // format postedAt themselves, so drop the machine string and keep human
  // relative labels ("2 h", "yesterday", "<YYYY-MM-DD>") untouched.
  return { postedAt, postedLabel: labelIsRawIso ? null : label || null };
}

/* ------------------------------------------------------------------ */
/* Page-chrome / stub guard                                            */
/* ------------------------------------------------------------------ */

const CHROME_LINES: RegExp[] = [
  /^按\s*【?\s*esc\s*】?\s*退出(?:网页|網頁)?全屏(?:模式)?$/iu,
  /^(?:press\s+)?(?:esc|échap|esc|eingabe|esc)\s+(?:to\s+)?(?:exit|leave|quitter|sortir|beenden|verlassen|salir|uscire|sair|sair|afsluiten|sair|выйти|вийти|çık|thoát|keluar|للخروج|ออก|終了|종료)\s+(?:full\s*screen|plein\s*écran|vollbild(?:modus)?|pantalla\s*completa|schermo\s*intero|ecrã\s*inteiro|tela\s*cheia|volledig\s*scherm|pełny\s*ekran|полноэкранн\p{L}*|полноэкранного\p{L}*|tam\s*ekran|toàn\s*màn\s*hình|layar\s*penuh|ملء\s*الشاشة|เต็มหน้าจอ|全画面|전체\s*화면|全螢幕|全屏)(?:模式|モード|모드)?$/iu,
  /^(?:no comments yet\.?(?:\s*(?:start the conversation|be the first to comment)\.?)?|start the conversation\.?|be the first to comment\.?)$/i,
  new RegExp(
    `^(?:${[
      ...MORE_LABELS,
      ...LESS_LABELS,
      ...TRANSLATION_LABELS,
      "show more", "show less", "view more", "see more", "see less", "unknown", "…", "...",
    ].map(escapeRegExp).join("|")})$`,
    "iu",
  ),
  /^(?:倍速|发现更多|發現更多|发现更多精彩内容|相關推薦|相关推荐)$/iu,
  /^在\s*rednote\s*app/i,
];

/**
 * Bare numbers, timestamps and carousel-style counters ("1/2", "12:30") are
 * page furniture on most surfaces. Bluesky is the exception: a thread post's
 * text ends with its own "1/4" counter inside `postText`, so that line is
 * content there and must survive archive-write normalization. Threads is the
 * other exception: a caption can open with a numeric-only line (e.g.
 * "123456"), so only fraction counters and clock timestamps are chrome there.
 */
const NUMERIC_CHROME_LINE = /^[\d:]{1,8}(?:\s*\/\s*[\d:]{1,8})?$/;
const THREADS_NUMERIC_CHROME_LINE = /^(?=.*[/:])[\d:]{1,8}(?:\s*\/\s*[\d:]{1,8})?$/;

/** Navigation/shell vocabulary that can appear as a whole text block on its own. */
const NAV_CHROME_WORDS = new Set([
  "home",
  "reels",
  "messages",
  "search",
  "notifications",
  "create",
  "profile",
  "also from meta",
  "explore",
  "more",
  "threads",
  "menu",
  "close",
  "back",
  "next",
  "previous",
  "send",
  "like",
  "comment",
  "share",
  "save",
  "follow",
  "following",
  ...[...ACTION_LABELS, ...AUTH_CHROME_LABELS, ...MORE_LABELS, ...LESS_LABELS, ...TRANSLATION_LABELS].map((word) =>
    word.normalize("NFKC").toLowerCase(),
  ),
]);

function isNavigationChromeOnly(lines: string[]): boolean {
  if (lines.length < 3) return false;
  const allNav = lines.every((line) => {
    const key = line.toLowerCase().replace(/[.!?]+$/g, "").trim();
    return NAV_CHROME_WORDS.has(key);
  });
  if (!allNav) return false;
  return lines.length >= 4 || lines.some((line) => /also from meta/i.test(line));
}

/**
 * Remove whole lines/sentences that are pure page furniture. Used as a last
 * line of defence at archive-write time: adapters strip most of this already,
 * but a Weibo video shell (`按【Esc】退出网页全屏模式`) or an Instagram detail
 * view (`No comments yet. Start the conversation.`) must never become a post.
 */
export function stripPageChrome(text: string, platform?: Platform): string {
  if (!text.trim()) return text;
  const lines = text.split(/\r?\n/);
  const nonEmpty = lines.map((line) => line.trim()).filter(Boolean);
  if (nonEmpty.length > 0 && isNavigationChromeOnly(nonEmpty)) return "";

  let removed = false;
  const kept = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    const numericChrome =
      platform !== "bluesky" &&
      (platform === "threads" ? THREADS_NUMERIC_CHROME_LINE : NUMERIC_CHROME_LINE).test(trimmed);
    if (numericChrome || CHROME_LINES.some((pattern) => pattern.test(trimmed))) {
      removed = true;
      return false;
    }
    return true;
  });
  if (!removed) return text;
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** True when the entire text is page chrome (and therefore carries no post). */
export function isPageChromeOnly(text: string): boolean {
  if (!text.trim()) return false;
  return stripPageChrome(text).trim().length === 0;
}

/* ------------------------------------------------------------------ */
/* URL hygiene                                                         */
/* ------------------------------------------------------------------ */

/**
 * Comment/reply permalinks identify a *comment*, not the post. A detail page
 * that re-reads one must not be merged into the original post.
 */
export function isCommentPermalink(raw: string | null | undefined, platform: Platform): boolean {
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (platform === "instagram" || platform === "threads") {
    if (/^\/(?:p|reels?|tv|t|post)\/[^/]+\/c\/[^/]+/i.test(path)) return true;
    if (/^\/@[^/]+\/post\/[^/]+\/c\/[^/]+/i.test(path)) return true;
  }
  if (platform === "facebook") {
    if (url.searchParams.has("comment_id") || url.searchParams.has("reply_comment_id")) return true;
    if (/\/(?:posts|permalink)\/[^/]+\/comments\/\d+/i.test(path)) return true;
  }
  return false;
}

const SHARE_TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "igshid",
  "igsh",
  "mibextid",
  "ref",
  "refsrc",
  "slsource",
  "share_url",
  "_rdr",
  "__cft__",
  "__tn__",
  "__eep__",
]);

function isShareTrackingParam(name: string, platform: Platform): boolean {
  const key = name.toLowerCase();
  if (SHARE_TRACKING_PARAMS.has(key) || key.startsWith("utm_") || key.startsWith("__")) return true;
  // Share-session tokens: safe to drop from the *share* link, never from the
  // observed URL (XHS `xsec_token` and signed CDN params must stay there).
  if (key === "si" && (platform === "youtube" || platform === "instagram" || platform === "threads")) return true;
  if (key === "s" && (platform === "instagram" || platform === "threads")) return true;
  return false;
}

const X_MEDIA_PATH = /(\/status\/\d+)\/(?:photo|video)(?:\/\d+)?$/i;
const IG_COMMENT_PATH = /^(\/(?:p|reels?|tv|t|post)\/[^/]+)\/c\/[^/]+(?:\/.*)?$/i;
const FB_COMMENT_PATH = /\/comments\/\d+$/i;

interface CleanedPath {
  path: string;
  changed: boolean;
  /** The path was only an analytics screen and names no post at all. */
  bareAnalytics: boolean;
}

function cleanPermalinkPath(pathname: string, platform: Platform, stripComments: boolean): CleanedPath {
  const original = pathname.replace(/\/+$/, "") || "/";
  let path = original.replace(/\/analytics$/i, "") || "/";
  let changed = path !== original;
  if (platform === "x") {
    const next = path.replace(X_MEDIA_PATH, "$1");
    if (next !== path) {
      path = next;
      changed = true;
    }
  }
  if (stripComments) {
    if (platform === "instagram" || platform === "threads") {
      const next = path.replace(IG_COMMENT_PATH, "$1");
      if (next !== path) {
        path = next;
        changed = true;
      }
    }
    if (platform === "facebook") {
      const next = path.replace(FB_COMMENT_PATH, "") || "/";
      if (next !== path) {
        path = next;
        changed = true;
      }
    }
  }
  return { path, changed, bareAnalytics: path === "/" && original !== "/" };
}

/**
 * Conflict-alias records (`<externalId>~dup~<hash>`) are the same post for URL
 * purposes: their observed/share URL still names the canonical post id.
 */
function unaliasedExternalId(externalId: string): string {
  return externalId.replace(/~dup~[0-9a-z]+$/i, "");
}

function samePostUrl(candidate: string, platform: Platform, externalId: string): { ok: boolean; permalink: ReturnType<typeof parsePermalink> } {
  const permalink = parsePermalink(candidate, platform);
  const base = unaliasedExternalId(externalId);
  return { ok: !permalink || permalink.externalId === externalId || permalink.externalId === base, permalink };
}

/**
 * Observed URL: keep exactly what the feed exposed (signed params and all),
 * but never keep a path that opens an analytics screen or a photo/video tab
 * in place of the post itself. Returns null when the cleaned URL would name a
 * different post.
 */
export function normalizeObservedUrl(
  raw: string | null | undefined,
  platform: Platform,
  externalId: string,
): string | null {
  const safe = safeHttpUrl(raw ?? "");
  if (!safe) return null;
  let url: URL;
  try {
    url = new URL(safe);
  } catch {
    return null;
  }
  const cleaned = cleanPermalinkPath(url.pathname, platform, false);
  if (!cleaned.changed) return safe;
  if (cleaned.bareAnalytics) return null;
  url.pathname = cleaned.path;
  const candidate = url.toString();
  if (!samePostUrl(candidate, platform, externalId).ok) return null;
  return candidate;
}

/**
 * Share URL: canonical permalink, tracking params stripped. Falls back to a
 * cleaned copy of the observed URL for platforms whose shapes parsePermalink
 * does not recognise. A URL that resolves to a different externalId is
 * dropped (null) instead of being stored as this post's canonical link.
 */
export function normalizeShareUrl(
  raw: string | null | undefined,
  platform: Platform,
  externalId: string,
): string | null {
  const safe = safeHttpUrl(raw ?? "");
  if (!safe) return null;
  let url: URL;
  try {
    url = new URL(safe);
  } catch {
    return null;
  }
  const cleaned = cleanPermalinkPath(url.pathname, platform, true);
  if (cleaned.bareAnalytics) return null;
  url.pathname = cleaned.path;
  removeSearchParams(url, (key) => isShareTrackingParam(key, platform));
  const candidate = url.toString();
  const { ok, permalink } = samePostUrl(candidate, platform, externalId);
  if (!ok) return null;
  return permalink?.canonicalUrl ?? candidate;
}

/* ------------------------------------------------------------------ */
/* Stats merge                                                         */
/* ------------------------------------------------------------------ */

const STAT_KEYS = ["reactions", "comments", "shares", "reposts", "views", "collects", "quotes"] as const;

/** A reaction label is a short platform word; longer strings are page noise. */
export const MAX_REACTION_TYPES = 8;
export const MAX_REACTION_LABEL = 24;

function reactionKey(label: string): string {
  return label.normalize("NFKC").toLowerCase();
}

/**
 * Keep both sides' named reaction counters, taking the higher count per label
 * and the richer label spelling. Counts only grow (same rule as the scalar
 * fields): a later capture that re-rendered fewer reaction icons must not erase
 * a counter an earlier capture actually saw.
 */
export function mergeReactionTypes(
  a: ReactionCount[] | undefined,
  b: ReactionCount[] | undefined,
): ReactionCount[] | undefined {
  if (!a?.length && !b?.length) return undefined;
  const byKey = new Map<string, ReactionCount>();
  for (const entry of [...(a ?? []), ...(b ?? [])]) {
    const key = reactionKey(entry.label);
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, { label: entry.label, count: entry.count });
      continue;
    }
    byKey.set(key, {
      label: entry.label.length > previous.label.length ? entry.label : previous.label,
      count: Math.max(previous.count, entry.count),
    });
  }
  const merged = [...byKey.values()]
    .sort((x, y) => y.count - x.count || x.label.localeCompare(y.label))
    .slice(0, MAX_REACTION_TYPES);
  return merged.length > 0 ? merged : undefined;
}

/**
 * Merge engagement counters field by field, keeping the higher value. Later
 * detail captures often omit some counters; absence or a lower number must
 * never make a counter regress.
 */
export function mergeStats(
  existing: PostStats | null | undefined,
  incoming: PostStats | null | undefined,
): PostStats | undefined {
  if (!existing && !incoming) return undefined;
  if (!existing) return incoming ?? undefined;
  if (!incoming) return existing;
  const merged: PostStats = {};
  for (const key of STAT_KEYS) {
    const a = existing[key];
    const b = incoming[key];
    if (a === undefined && b === undefined) continue;
    merged[key] = Math.max(a ?? 0, b ?? 0);
  }
  const reactionTypes = mergeReactionTypes(existing.reactionTypes, incoming.reactionTypes);
  if (reactionTypes) merged.reactionTypes = reactionTypes;
  const heat = incoming.heat ?? existing.heat;
  if (heat) merged.heat = heat;
  return Object.keys(merged).length > 0 ? merged : undefined;
}

const PLATFORMS: Platform[] = [
  "facebook",
  "instagram",
  "threads",
  "x",
  "xiaohongshu",
  "reddit",
  "hackernews",
  "substack",
  "bluesky",
  "youtube",
  "weibo",
  "zhihu",
  "douyin",
  "web",
];
const KINDS: PostKind[] = ["post", "article", "reel", "video", "photo", "story", "thread", "note", "unknown"];
const SURFACES: Surface[] = [
  "home",
  "profile",
  "group",
  "forum",
  "explore",
  "reels",
  "search",
  "saved",
  "post",
  "unknown",
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Finite and >= 0 — counts and durations can never be negative. */
function nonNegativeNumber(value: unknown): number | undefined {
  const number = asFiniteNumber(value);
  return number != null && number >= 0 ? number : undefined;
}

/** A BCP-47-ish tag: `en`, `zh-Hant`, `yue-HK`, … — anything else is dropped. */
function normalizeLangTag(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const tag = value.trim().replace(/_/g, "-");
  return tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
}

/** Trim strings, cut each to `maxLength`, drop empties and dedupe. */
function uniqueNormalizedStrings(value: unknown, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().slice(0, maxLength))
        .filter(Boolean),
    ),
  );
}

function enumValue<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === "string" && (allowed as string[]).includes(value) ? (value as T) : fallback;
}

function normalizeAuthor(value: unknown): Author {
  const record = asRecord(value);
  if (!record) return { name: "Unknown" };
  const name = asString(record.name, MAX_AUTHOR_LENGTH).trim() || "Unknown";
  return {
    name,
    handle: asString(record.handle, MAX_AUTHOR_LENGTH).trim() || undefined,
    url: safeHttpUrl(asString(record.url, 2_000)),
    avatar: safeImageSrc(asString(record.avatar, 2_000)),
    id: asString(record.id, MAX_AUTHOR_LENGTH).trim() || undefined,
    followers: nonNegativeNumber(record.followers),
    followersLabel: asString(record.followersLabel, 80).trim() || undefined,
    verified: record.verified === true ? true : undefined,
  };
}

function normalizeMedia(value: unknown): MediaRef[] {
  if (!Array.isArray(value)) return [];
  const byKey = new Map<string, MediaRef>();
  for (const entry of value.slice(0, MAX_MEDIA_PER_POST)) {
    const record = asRecord(entry);
    if (!record) continue;
    // Media URLs use the same policy as rendering: https everywhere, plus the
    // data: images that local demo/QA archives embed. Capture never writes
    // data: URLs, so this only widens what the UI can *read*.
    const url = safeImageSrc(asString(record.url, 4_000));
    if (!url) continue;
    const media: MediaRef = {
      url,
      kind: enumValue(record.kind, ["image", "video", "poster"], "image"),
      alt: asString(record.alt, MAX_MEDIA_ALT_LENGTH) || undefined,
      width: asFiniteNumber(record.width),
      height: asFiniteNumber(record.height),
    };
    const snapshot = asString(record.snapshot, 200).trim();
    if (snapshot) media.snapshot = snapshot;
    // Re-signed CDN URLs differ only in their query string. Collapse those
    // copies by pathname and let the poster role win over a duplicate slide.
    const key = mediaDedupeKey(url);
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, media);
    } else if (previous.kind === "image" && media.kind === "poster") {
      // A poster role wins over a plain slide, but the earlier reference may
      // already carry the locally stored fallback key.
      byKey.set(key, {
        ...media,
        snapshot: media.snapshot ?? previous.snapshot,
        alt: media.alt ?? previous.alt,
        width: media.width ?? previous.width,
        height: media.height ?? previous.height,
      });
    } else if (!previous.snapshot && media.snapshot) {
      previous.snapshot = media.snapshot;
      if (!previous.alt && media.alt) previous.alt = media.alt;
    }
  }
  return Array.from(byKey.values());
}

function normalizeContext(value: unknown): PostContext {
  const record = asRecord(value);
  if (!record) return { surface: "unknown" };
  return {
    surface: enumValue(record.surface, SURFACES, "unknown"),
    sourceName: asString(record.sourceName, MAX_AUTHOR_LENGTH) || undefined,
    sourceUrl: safeHttpUrl(asString(record.sourceUrl, 2_000)),
    siteName: asString(record.siteName, MAX_AUTHOR_LENGTH) || undefined,
    sponsored: record.sponsored === true ? true : undefined,
  };
}

function normalizeSignals(value: unknown): string[] {
  return uniqueNormalizedStrings(value, 60).slice(0, MAX_AD_SIGNALS);
}

function inferIsAd(record: Record<string, unknown>, context: PostContext): boolean {
  return record.isAd === true || context.sponsored === true;
}

function inferIsForum(platform: Platform, context: PostContext, record: Record<string, unknown>): boolean {
  if (record.isForum === true) return true;
  if (context.surface === "group" || context.surface === "forum") return true;
  return platform === "reddit";
}

/**
 * A reaction breakdown is the platform's own vocabulary, so labels are kept
 * verbatim (trimmed and length-capped) rather than mapped onto an invented
 * enum. Unknown, empty and negative entries are dropped, duplicates collapse to
 * the higher count, and only the largest few survive.
 */
function normalizeReactionTypes(value: unknown): ReactionCount[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const byKey = new Map<string, ReactionCount>();
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const label = asString(record.label, MAX_REACTION_LABEL).trim();
    const raw = nonNegativeNumber(record.count);
    if (!label || raw === undefined) continue;
    const count = Math.trunc(raw);
    const key = reactionKey(label);
    const previous = byKey.get(key);
    if (!previous || count > previous.count) byKey.set(key, { label, count });
  }
  const types = [...byKey.values()]
    .sort((x, y) => y.count - x.count || x.label.localeCompare(y.label))
    .slice(0, MAX_REACTION_TYPES);
  return types.length > 0 ? types : undefined;
}

function normalizeStats(value: unknown): PostStats | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const heat = asString(record.heat, MAX_HEAT_LENGTH).trim();
  const stats: PostStats = {
    reactions: asFiniteNumber(record.reactions),
    comments: asFiniteNumber(record.comments),
    shares: asFiniteNumber(record.shares),
    reposts: asFiniteNumber(record.reposts),
    views: asFiniteNumber(record.views),
    collects: asFiniteNumber(record.collects),
    quotes: asFiniteNumber(record.quotes),
    reactionTypes: normalizeReactionTypes(record.reactionTypes),
    heat: heat || undefined,
  };
  return Object.values(stats).some((entry) => entry !== undefined) ? stats : undefined;
}

/**
 * Validate a quoted/reposted snapshot. Deliberately shallow: the caller passes
 * the parent platform for records that omit it, and anything deeper than
 * MAX_QUOTE_DEPTH is folded into `text` instead of stored as another level.
 */
function normalizeQuoted(
  value: unknown,
  parentPlatform: Platform,
  depth = 1,
  trim?: ImportTrimReport,
): QuotedRef | null {
  const record = asRecord(value);
  if (!record) return null;
  if (depth > MAX_QUOTE_DEPTH) return null;

  if (trim) {
    if (typeof record.text === "string" && record.text.length > MAX_QUOTED_TEXT) {
      trim.quotedText += record.text.length - MAX_QUOTED_TEXT;
    }
    if (Array.isArray(record.media) && record.media.length > 6) {
      trim.quotedMedia += record.media.length - 6;
    }
  }

  const platform = PLATFORMS.includes(record.platform as Platform)
    ? (record.platform as Platform)
    : parentPlatform;
  const text = asString(record.text, MAX_QUOTED_TEXT).trim();
  const media = normalizeMedia(record.media).slice(0, 6);
  const author = normalizeAuthor(record.author);
  const externalId = asString(record.externalId, 256).trim() || undefined;
  const rawUrl = safeHttpUrl(asString(record.url, 4_000));
  const url =
    rawUrl && !isCommentPermalink(rawUrl, platform)
      ? externalId
        ? normalizeShareUrl(rawUrl, platform, externalId)
        : rawUrl
      : null;
  const posted = normalizePosted(record.postedAt, record.postedLabel);
  const lang = normalizeLangTag(record.lang);
  const translatedFrom = asString(record.translatedFrom, MAX_TRANSLATED_FROM_LENGTH).trim() || undefined;
  if (trim && typeof record.sourceText === "string" && record.sourceText.length > MAX_QUOTED_TEXT) {
    trim.quotedText += record.sourceText.length - MAX_QUOTED_TEXT;
  }
  const sourceText = asString(record.sourceText, MAX_QUOTED_TEXT).trim() || undefined;
  const stats = normalizeStats(record.stats);
  const rawTopics = uniqueNormalizedStrings(record.topics, MAX_TOPIC_LENGTH).slice(0, MAX_TOPICS);
  const topics = rawTopics.length > 0 ? rawTopics : undefined;

  // A quote with nothing readable is still worth recording: "this post quoted
  // something that is now gone" is information the author can no longer get.
  if (!text && media.length === 0 && !externalId && !url && author.name === "Unknown" && record.unavailable !== true) {
    return null;
  }

  const inner =
    depth < MAX_QUOTE_DEPTH ? normalizeQuoted(record.quoted, platform, depth + 1, trim) : null;
  const innerDepth =
    inner?.innerDepth != null ? Math.min(inner.innerDepth + 1, MAX_QUOTE_DEPTH) : Number(record.innerDepth) === 2 ? 2 : 1;

  return {
    platform,
    externalId,
    url: url ?? null,
    author,
    text: inner?.text ? [text, inner.text].filter(Boolean).join("\n\n") : text,
    media: media.length > 0 ? media : inner?.media ?? [],
    postedAt: posted.postedAt,
    postedLabel: posted.postedLabel,
    lang,
    translatedFrom,
    sourceText,
    stats,
    topics,
    innerDepth: inner ? innerDepth : innerDepth > 1 ? innerDepth : undefined,
    unavailable: record.unavailable === true ? true : inner?.unavailable || undefined,
  };
}

/**
 * Validate a capture payload coming from a content script or test.
 *
 * Import passes a `trim` report in (the capture path does not) so an archive
 * over any of the size caps can be reported honestly to the user.
 */
const MAX_POLL_OPTIONS = 30;
const MAX_POLL_OPTION_LENGTH = 300;
const POST_SUBTYPES: PostSubtype[] = ["ask", "show", "launch", "poll", "job", "tell"];

function normalizeSubtype(value: unknown): PostSubtype | undefined {
  return typeof value === "string" && (POST_SUBTYPES as string[]).includes(value)
    ? (value as PostSubtype)
    : undefined;
}

function normalizePollOptions(value: unknown): PollOption[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PollOption[] = [];
  for (const item of value.slice(0, MAX_POLL_OPTIONS)) {
    const record = asRecord(item);
    if (!record) continue;
    const text = asString(record.text, MAX_POLL_OPTION_LENGTH).trim();
    if (!text) continue;
    const points = nonNegativeNumber(record.points);
    out.push(points == null ? { text } : { text, points });
  }
  return out.length > 0 ? out : undefined;
}

const MAX_LINK_TITLE_LENGTH = 240;
const MAX_LINK_DESCRIPTION_LENGTH = 600;
const MAX_LINK_SITE_NAME_LENGTH = 80;

/**
 * The rendered link card's own metadata — distinct from `description` (the
 * post body's longer text) and `outboundUrl` (where the card points).
 */
function normalizeLinkPreview(value: unknown): LinkPreview | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const title = asString(record.title, MAX_LINK_TITLE_LENGTH).trim() || undefined;
  const description = asString(record.description, MAX_LINK_DESCRIPTION_LENGTH).trim() || undefined;
  const siteName = asString(record.siteName, MAX_LINK_SITE_NAME_LENGTH).trim() || undefined;
  const image = safeHttpUrl(asString(record.image, 4_000)) ?? undefined;
  if (!title && !description && !siteName && !image) return undefined;
  return { title, description, siteName, image };
}

export function normalizeDraft(value: unknown): PostDraft | null {
  return normalizeDraftInner(value, undefined);
}

/** Validate a draft and add any size-cap cuts to a running report. */
export function normalizeDraftWithReport(value: unknown, trim: ImportTrimReport): PostDraft | null {
  return normalizeDraftInner(value, trim);
}

function normalizeDraftInner(value: unknown, trim?: ImportTrimReport): PostDraft | null {
  const record = asRecord(value);
  if (!record) return null;

  const platform = enumValue(record.platform, PLATFORMS, "facebook");
  if (!PLATFORMS.includes(record.platform as Platform)) return null;

  let externalId = asString(record.externalId, 256).trim();
  if (!externalId && typeof record.id === "string" && record.id.includes(":")) {
    // Older exports sometimes only carry the composite id.
    externalId = record.id.split(":").slice(1).join(":").slice(0, 256);
  }
  if (!externalId) return null;

  if (trim) {
    if (typeof record.text === "string" && record.text.length > MAX_TEXT_LENGTH) {
      trim.text += record.text.length - MAX_TEXT_LENGTH;
    }
    if (typeof record.description === "string" && record.description.length > MAX_DESCRIPTION_LENGTH) {
      trim.description += record.description.length - MAX_DESCRIPTION_LENGTH;
    }
    if (typeof record.sourceText === "string" && record.sourceText.length > MAX_TEXT_LENGTH) {
      trim.sourceText += record.sourceText.length - MAX_TEXT_LENGTH;
    }
    if (Array.isArray(record.media) && record.media.length > MAX_MEDIA_PER_POST) {
      trim.media += record.media.length - MAX_MEDIA_PER_POST;
    }
  }

  const rawText = asString(record.text, MAX_TEXT_LENGTH);
  const text = stripPageChrome(rawText, platform);
  const media = normalizeMedia(record.media);
  const rawUrl = asString(record.url, 4_000);
  const rawShareUrl = asString(record.shareUrl, 4_000);
  // A comment/reply permalink is a different entity from the post: accepting
  // it would let a detail capture key onto (and overwrite) the original.
  if (isCommentPermalink(rawUrl, platform) || isCommentPermalink(rawShareUrl, platform)) return null;
  const url = normalizeObservedUrl(rawUrl, platform, externalId);
  const shareUrl = normalizeShareUrl(rawShareUrl, platform, externalId);
  const textWasChromeOnly = rawText.trim().length > 0 && text.trim().length === 0;
  // A capture whose whole text was page furniture is a failed read, not a
  // post: Weibo's full-screen video shell (`按【Esc】退出网页全屏模式` plus
  // player frames) and IG's "No comments yet" detail shell must not create a
  // record, even when they collected media or stats along the way.
  if (textWasChromeOnly) return null;
  if (!text.trim() && media.length === 0 && !url) return null;

  const capturedAt = asFiniteNumber(record.capturedAt) ?? Date.now();
  const posted = normalizePosted(record.postedAt, record.postedLabel);
  const context = normalizeContext(record.context);
  const outboundUrl = safeHttpUrl(asString(record.outboundUrl, 4_000));
  const quoted = normalizeQuoted(record.quoted, platform, 1, trim);
  const replyToPost = normalizeQuoted(record.replyToPost, platform, 1, trim);
  const description = asString(record.description, MAX_DESCRIPTION_LENGTH).trim() || undefined;
  const lang = normalizeLangTag(record.lang);
  const durationSec = nonNegativeNumber(record.durationSec);
  const edited = record.edited === true ? true : undefined;
  const translatedFrom = asString(record.translatedFrom, MAX_TRANSLATED_FROM_LENGTH).trim() || undefined;
  const sourceText = asString(record.sourceText, MAX_TEXT_LENGTH).trim() || undefined;
  const rawTopics = uniqueNormalizedStrings(record.topics, MAX_TOPIC_LENGTH).slice(0, MAX_TOPICS);
  const topics = rawTopics.length > 0 ? rawTopics : undefined;
  const source = asString(record.source, MAX_SOURCE_LENGTH).trim() || undefined;
  const audio = asString(record.audio, MAX_AUDIO_LENGTH).trim() || undefined;
  const rawCoauthors = uniqueNormalizedStrings(record.coauthors, MAX_TOPIC_LENGTH).slice(0, MAX_COAUTHORS);
  const coauthors = rawCoauthors.length > 0 ? rawCoauthors : undefined;
  const audience = asString(record.audience, MAX_AUDIENCE_LENGTH).trim() || undefined;
  const location = asString(record.location, MAX_LOCATION_LENGTH).trim() || undefined;
  const linkPreview = normalizeLinkPreview(record.linkPreview);
  const subtype = normalizeSubtype(record.subtype);
  const pollOptions = normalizePollOptions(record.pollOptions);
  const articleTitle = asString(record.articleTitle, MAX_ARTICLE_TITLE_LENGTH).trim() || undefined;
  const flair = asString(record.flair, MAX_FLAIR_LENGTH).trim() || undefined;
  const nsfw = record.nsfw === true ? true : undefined;
  const spoiler = record.spoiler === true ? true : undefined;
  const paywalled = record.paywalled === true ? true : undefined;
  const replyTo = Array.isArray(record.replyTo)
    ? uniqueNormalizedStrings(record.replyTo, MAX_AUTHOR_LENGTH).slice(0, 4)
    : [];
  const replyToId = asString(record.replyToId, 256).trim() || undefined;
  const openedFrom = asString(record.openedFrom, 256).trim() || undefined;

  return {
    platform,
    externalId,
    idQuality: enumValue<IdQuality>(record.idQuality, ["canonical", "derived"], "derived"),
    kind: enumValue(record.kind, KINDS, "unknown"),
    url: url ?? null,
    shareUrl: shareUrl ?? null,
    author: normalizeAuthor(record.author),
    text,
    media,
    context,
    stats: normalizeStats(record.stats),
    outboundUrl: outboundUrl ?? null,
    lang,
    description,
    durationSec,
    edited,
    translatedFrom,
    sourceText,
    topics,
    source,
    audio,
    coauthors,
    audience,
    location,
    linkPreview,
    subtype,
    pollOptions,
    articleTitle,
    flair,
    nsfw,
    spoiler,
    paywalled,
    ...(replyTo.length > 0 ? { replyTo } : {}),
    ...(replyToId ? { replyToId } : {}),
    ...(openedFrom ? { openedFrom } : {}),
    quoted,
    replyToPost,
    postedAt: posted.postedAt,
    postedLabel: posted.postedLabel,
    capturedAt: capturedAt > 0 ? capturedAt : Date.now(),
    isAd: inferIsAd(record, context),
    isForum: inferIsForum(platform, context, record),
    hasMedia: media.length > 0,
    adSignals: normalizeSignals(record.adSignals),
  };
}

export interface StoredPostNormalization {
  post: CapturedPost | null;
  /** Size-cap cuts applied while validating this record. Zeroes when intact. */
  trimmed: ImportTrimReport;
}

/**
 * Validate an imported archive record and report what validate-on-import cut.
 * Invalid records return `post: null`; their count contribution should be
 * ignored by callers because nothing is stored for them.
 */
export function normalizeStoredPostWithReport(value: unknown): StoredPostNormalization {
  const trimmed = emptyImportTrimReport();
  const record = asRecord(value);
  if (!record) return { post: null, trimmed };
  const draft = normalizeDraftWithReport(record, trimmed);
  if (!draft) return { post: null, trimmed };

  // Always recompute the id from platform + externalId; a file cannot create
  // aliases by supplying a mismatched composite id.
  const id = `${draft.platform}:${draft.externalId}`;

  const allTags = uniqueNormalizedStrings(record.tags, MAX_TAG_LENGTH);
  if (allTags.length > MAX_TAGS) trimmed.tags += allTags.length - MAX_TAGS;
  const allSignals = uniqueNormalizedStrings(record.adSignals, 60);
  if (allSignals.length > MAX_AD_SIGNALS) trimmed.adSignals += allSignals.length - MAX_AD_SIGNALS;
  const tags = allTags.slice(0, MAX_TAGS);

  const lastSeenAt = asFiniteNumber(record.lastSeenAt);
  const sightings = asFiniteNumber(record.sightings);

  return {
    post: {
      ...draft,
      id,
      shareUrl: draft.shareUrl ?? null,
      lastSeenAt: lastSeenAt && lastSeenAt > 0 ? lastSeenAt : draft.capturedAt,
      sightings: sightings && sightings > 0 ? Math.floor(sightings) : 1,
      saved: record.saved === true,
      tags,
      authorKey: normalizeAuthorKey(draft.author),
      isAd: draft.isAd === true,
      isForum: draft.isForum === true,
      hasMedia: draft.media.length > 0,
      adSignals: draft.adSignals ?? [],
      viewMs: asFiniteNumber(record.viewMs) ?? 0,
      views: asFiniteNumber(record.views) ?? 1,
      lastViewedAt: asFiniteNumber(record.lastViewedAt) ?? 0,
      version: 1,
    },
    trimmed,
  };
}

/** Validate an imported archive record into a safe stored post. */
export function normalizeStoredPost(value: unknown): CapturedPost | null {
  return normalizeStoredPostWithReport(value).post;
}

export function normalizeTagList(value: unknown): string[] {
  return uniqueNormalizedStrings(value, MAX_TAG_LENGTH).slice(0, MAX_TAGS);
}

export const MAX_PROFILE_BIO = 1_200;
export const MAX_PROFILE_VIEW_MS = 86_400_000;

/** Validate a profile/author-page payload from a content script. */
export function normalizeProfileDraft(value: unknown): ProfileDraft | null {
  const record = asRecord(value);
  if (!record) return null;
  if (!PLATFORMS.includes(record.platform as Platform)) return null;
  const platform = record.platform as Platform;

  const handle = asString(record.handle, MAX_AUTHOR_LENGTH).trim();
  if (!handle) return null;

  const url = safeHttpUrl(asString(record.url, 2_000));
  if (!url) return null;

  const name = asString(record.name, MAX_AUTHOR_LENGTH).trim() || handle;
  const avatar = safeImageSrc(asString(record.avatar, 2_000));
  const bio = asString(record.bio, MAX_PROFILE_BIO).trim() || undefined;
  const followers = asFiniteNumber(record.followers);
  const context = normalizeContext(record.context);
  const capturedAt = asFiniteNumber(record.capturedAt) ?? Date.now();

  return {
    platform,
    handle,
    name,
    url,
    avatar,
    bio,
    followersLabel: asString(record.followersLabel, MAX_LABEL_LENGTH).trim() || undefined,
    followers:
      followers !== undefined && followers >= 0 && followers < 1e12 ? Math.round(followers) : undefined,
    context: { ...context, surface: context.surface === "unknown" ? "profile" : context.surface },
    capturedAt: capturedAt > 0 ? capturedAt : Date.now(),
  };
}

/** Validate an imported profile record into a safe stored profile. */
export function normalizeStoredProfile(value: unknown): CapturedProfile | null {
  const record = asRecord(value);
  if (!record) return null;
  const draft = normalizeProfileDraft(record);
  if (!draft) return null;

  const viewMs = Math.min(Math.max(asFiniteNumber(record.viewMs) ?? 0, 0), MAX_PROFILE_VIEW_MS * 31);
  const visits = Math.max(1, Math.floor(asFiniteNumber(record.visits) ?? 1));
  const firstSeenAt = asFiniteNumber(record.firstSeenAt) ?? draft.capturedAt;
  const lastSeenAt = asFiniteNumber(record.lastSeenAt) ?? draft.capturedAt;
  const lastViewMs = Math.min(Math.max(asFiniteNumber(record.lastViewMs) ?? 0, 0), MAX_PROFILE_VIEW_MS);

  return {
    ...draft,
    id: `${draft.platform}:${draft.handle}`,
    viewMs,
    visits,
    firstSeenAt: firstSeenAt > 0 ? firstSeenAt : draft.capturedAt,
    lastSeenAt: lastSeenAt > 0 ? lastSeenAt : draft.capturedAt,
    lastViewMs,
    saved: record.saved === true,
    tags: normalizeTagList(record.tags),
    version: 1,
  };
}
