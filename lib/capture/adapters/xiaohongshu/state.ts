import {
  buildDraft,
  findCardsByPermalinks,
  genericText,
  mediaFor,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";

const CARD_SELECTOR = 'section.note-item, div.note-item, [class*="note-item"]';

/** Elements rendered inside/around the open note that are not the note. */
const NOISE_SELECTOR = [
  ".comment-item",
  '[class*="comment-item"]',
  ".comments-container",
  '[class*="comments-container"]',
  '[class*="comments-el"]',
  ".xhs-note-hover-preview",
  '[class*="hover-preview"]',
  'section.note-item',
  ".note-item",
  '[class*="recommend"]',
  '[class*="related-note"]',
  ".xhs-rednote-sidebar",
  '[class*="rednote-sidebar"]',
  '[class*="download-attribution"]',
  ".login-modal",
  '[class*="login-modal"]',
  ".share-popup",
  '[class*="share-popup"]',
].join(", ");

/** The detail view always renders the note's own title/description anchors. */
const DETAIL_ANCHOR_SELECTOR = "#detail-title, #detail-desc";
/** Detail-overlay containers; only present when a note detail is actually open. */
const DETAIL_CONTAINER_SELECTOR = "#noteContainer, .note-detail-mask, [class*='note-detail-mask']";

function notNested(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(CARD_SELECTOR));
}

/** True when `node` is (or sits inside) chrome nested within `root`. */
function inNoise(node: Element | null, root: HTMLElement): boolean {
  let current: Element | null = node;
  while (current && current !== root) {
    if (current.matches(NOISE_SELECTOR)) return true;
    current = current.parentElement;
  }
  return false;
}

/**
 * Find the element that owns the currently open note detail.
 *
 * The detail page is an overlay on top of the home feed, so the whole document
 * contains the recommendation cards, hover previews and app-promo sidebar as
 * well. Starting from `#detail-title` / `#detail-desc`, climb to the note's
 * own container — never above it into the feed.
 */
function detailRootFor(element: HTMLElement): HTMLElement | null {
  const anchor = element.matches(DETAIL_ANCHOR_SELECTOR)
    ? element
    : element.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (!anchor) {
    // Layouts without the #detail-* anchors still open a detail overlay; the
    // container id/class is only mounted when a note detail is on screen.
    if (element.matches(DETAIL_CONTAINER_SELECTOR)) return element;
    return element.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
  }

  let node: HTMLElement | null = anchor.parentElement;
  let fallback: HTMLElement | null = null;
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.matches("#noteContainer, .note-container, [class*='note-container']")) return node;
    if (
      node.matches(
        ".note-detail-mask, [class*='note-detail-mask'], .note-detail, [class*='note-detail'], .note-scroller, [class*='note-scroller']",
      )
    ) {
      fallback ??= node;
      if (node.matches(".note-detail-mask, [class*='note-detail-mask'], .note-detail, [class*='note-detail']")) {
        return node;
      }
    }
    if (node.matches(".note-content, [class*='note-content']")) fallback ??= node;
    // A detail overlay can live inside a feed card; that card is still chrome.
    if (node.matches(CARD_SELECTOR)) break;
    node = node.parentElement;
  }
  return fallback ?? anchor.closest<HTMLElement>(".note-content, [class*='note-content']") ?? anchor.parentElement;
}

function activeDetailRoot(doc: Document): HTMLElement | null {
  const anchor = doc.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (anchor) return detailRootFor(anchor);
  return doc.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
}

function detailRootIn(root: ParentNode): HTMLElement | null {
  if (root instanceof HTMLElement && root.matches(DETAIL_ANCHOR_SELECTOR)) {
    return detailRootFor(root);
  }
  const anchor = root.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (anchor) return detailRootFor(anchor);
  if (root instanceof HTMLElement && root.matches(DETAIL_CONTAINER_SELECTOR)) return root;
  return root.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
}

/* ------------------------------------------------------------------------- */
/* Note state embedded in the detail page                                    */
/* ------------------------------------------------------------------------- */

/**
 * The live detail page serialises the open note into
 * `<script>window.__INITIAL_STATE__ = {...}</script>`. It is the only place
 * that carries every slide (the gallery mounts images lazily, so the DOM may
 * only hold the first one or two), the real note type (a LIVE-photo note is
 * `normal` even though it renders motion `<video>` previews) and the full
 * interaction counters including 收藏.
 *
 * Content scripts live in an isolated world and cannot read the page's global
 * variable, so the text of the script element is read and the note block is
 * parsed without evaluating page JavaScript.
 */
interface XhsStateImage {
  urlDefault?: string;
  urlPre?: string;
  url?: string;
  width?: number;
  height?: number;
  livePhoto?: boolean;
  infoList?: Array<{ imageScene?: string; url?: string }>;
}

interface XhsStateNote {
  noteId?: string;
  type?: string;
  title?: string;
  desc?: string;
  time?: number;
  lastUpdateTime?: number;
  user?: { nickname?: string; avatar?: string; userId?: string };
  interactInfo?: {
    likedCount?: string;
    collectedCount?: string;
    commentCount?: string;
    shareCount?: string;
  };
  imageList?: XhsStateImage[];
  video?: unknown;
}

/** Return the balanced `{…}` block starting at `open`, string-aware. */
function balancedObjectAt(raw: string, open: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = open; index < raw.length; index += 1) {
    const char = raw[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return raw.slice(open, index + 1);
    }
  }
  return null;
}

/**
 * The SSR state is a JavaScript object literal, not JSON: it contains bare
 * `undefined` (and occasionally `NaN` / `Infinity`). Replace those tokens
 * outside of strings with `null` so the note block can go through JSON.parse.
 */
function sanitizeLooseJson(raw: string): string {
  let output = "";
  let inString = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (inString) {
      output += char;
      if (char === "\\") {
        output += raw[index + 1] ?? "";
        index += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (raw.startsWith("-Infinity", index)) {
      output += "null";
      index += "-Infinity".length - 1;
      continue;
    }
    let replaced = false;
    for (const token of ["undefined", "NaN", "Infinity"]) {
      const before = raw[index - 1] ?? "";
      const after = raw[index + token.length] ?? "";
      if (
        raw.startsWith(token, index) &&
        !/[A-Za-z0-9_$]/.test(before) &&
        !/[A-Za-z0-9_$]/.test(after)
      ) {
        output += "null";
        index += token.length - 1;
        replaced = true;
        break;
      }
    }
    if (!replaced) output += char;
  }
  return output;
}

function readStateNote(doc: Document, preferredId: string | null | undefined): XhsStateNote | null {
  for (const script of Array.from(doc.scripts)) {
    const text = script.textContent ?? "";
    if (!text.includes('"noteDetailMap"') || text.length > 2_000_000) continue;
    const mapAt = text.indexOf('"noteDetailMap"');
    const mapOpen = text.indexOf("{", mapAt + '"noteDetailMap"'.length);
    if (mapOpen < 0) continue;
    const block = balancedObjectAt(text, mapOpen);
    if (!block) continue;
    let map: Record<string, { note?: unknown }>;
    try {
      map = JSON.parse(sanitizeLooseJson(block)) as Record<string, { note?: unknown }>;
    } catch {
      continue;
    }
    if (!map || typeof map !== "object") continue;
    const current = /"currentNoteId"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    // Never fall back to `currentNoteId` when we know which note this root
    // represents: that would apply another note's state to the opened detail.
    const keys: string[] = [];
    if (preferredId) keys.push(preferredId);
    else if (current) keys.push(current);
    const mapKeys = Object.keys(map);
    if (keys.length === 0 && mapKeys.length === 1) keys.push(mapKeys[0]!);
    for (const key of keys) {
      const entry = map[key];
      if (!entry || typeof entry !== "object" || !entry.note || typeof entry.note !== "object") {
        continue;
      }
      const note = entry.note as XhsStateNote;
      if (note.noteId && note.noteId !== key) continue;
      return note;
    }
  }
  return null;
}

/** True only for real video notes; LIVE-photo notes are `normal`. */
function stateIsVideo(note: XhsStateNote | null): boolean | undefined {
  if (!note) return undefined;
  if (typeof note.type === "string" && note.type) return note.type === "video";
  if (note.video && typeof note.video === "object") return true;
  return undefined;
}

function httpsUrl(raw: string | null | undefined): string | undefined {
  const safe = safeHttpUrl(raw?.trim());
  return safe ? safe.replace(/^http:\/\//i, "https://") : undefined;
}

function stateImageUrl(entry: XhsStateImage): string | undefined {
  // `urlDefault` is the full-quality default; infoList repeats the same
  // scenes (WB_DFT is the default, WB_PRV the preview). Prefer DFT.
  const info = Array.isArray(entry.infoList) ? entry.infoList : [];
  const ordered = [
    ...info.filter((item) => item?.imageScene === "WB_DFT").map((item) => item?.url),
    ...info.filter((item) => item?.imageScene !== "WB_DFT").map((item) => item?.url),
  ];
  for (const raw of [entry.urlDefault, ...ordered, entry.urlPre, entry.url]) {
    const url = httpsUrl(raw);
    if (url) return url;
  }
  return undefined;
}

/**
 * An XHS image asset is served through several CDN transforms of the same
 * file: the asset id (the file name before the `!` suffix) stays, while the
 * path hash and the suffix change. The r7 detail returned the same asset as
 * `…/1040g2sg…!nc_n_webp_mw_1` (640×853) and
 * `…/1040g2sg…!nd_dft_wlteh_webp_3` (1080×1440) — two entries URL equality
 * could never fold. Dedupe on the asset id and keep the best variant.
 */
function xhsAssetId(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const file = pathname.slice(pathname.lastIndexOf("/") + 1);
    const asset = file.split("!")[0];
    if (asset) return asset;
  } catch {
    // Not a URL: use the whole string as the asset key.
  }
  return url;
}

function xhsVariantArea(ref: MediaRef): number {
  return (ref.width ?? 0) * (ref.height ?? 0);
}

/** Quality hint used only when the variant dimensions are missing. */
function xhsVariantRank(url: string): number {
  const bang = url.indexOf("!");
  if (bang < 0) return 2; // untouched original
  const suffix = url.slice(bang + 1).toLowerCase();
  if (suffix.includes("dft")) return 3; // full-quality default
  if (suffix.includes("mw_1") || suffix.includes("prv") || suffix.includes("preview")) return 1;
  return 2;
}

/**
 * Keep one MediaRef per XHS asset, in first-seen order. The largest variant
 * wins (pixel area first, then the transform quality when dimensions are
 * absent); a later smaller duplicate never replaces the larger one.
 */
function dedupeXhsMedia(refs: MediaRef[]): MediaRef[] {
  const indexByAsset = new Map<string, number>();
  const out: MediaRef[] = [];
  for (const ref of refs) {
    const index = indexByAsset.get(xhsAssetId(ref.url));
    if (index === undefined) {
      indexByAsset.set(xhsAssetId(ref.url), out.length);
      out.push(ref);
      continue;
    }
    const current = out[index]!;
    const area = xhsVariantArea(ref);
    const currentArea = xhsVariantArea(current);
    const better =
      area !== currentArea ? area > currentArea : xhsVariantRank(ref.url) > xhsVariantRank(current.url);
    if (better) out[index] = ref;
  }
  return out;
}

function stateMedia(note: XhsStateNote | null, isVideo: boolean): MediaRef[] {
  const list = Array.isArray(note?.imageList) ? note.imageList : [];
  const refs: MediaRef[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const url = stateImageUrl(entry);
    if (!url) continue;
    const ref: MediaRef = { url, kind: isVideo ? "poster" : "image" };
    const width = Number(entry.width);
    const height = Number(entry.height);
    if (Number.isFinite(width) && width > 0) ref.width = Math.round(width);
    if (Number.isFinite(height) && height > 0) ref.height = Math.round(height);
    refs.push(ref);
  }
  return dedupeXhsMedia(refs);
}

function stateAuthorFields(note: XhsStateNote | null): {
  name?: string;
  avatar?: string;
  userId?: string;
} {
  const user = note?.user;
  if (!user) return {};
  const name = normalizeWhitespace(typeof user.nickname === "string" ? user.nickname : "");
  const userId = typeof user.userId === "string" ? user.userId.trim() : "";
  return { name: name || undefined, avatar: httpsUrl(user.avatar), ...(userId ? { userId } : {}) };
}

/**
 * XHS's note state uses an empty string for a counter the detail page shows
 * without a number: r7 note <note-id> had `likedCount: ""` and
 * `collectedCount: ""` beside `commentCount: "11"` — stable for 17s, with the
 * like and collect buttons rendered without a number. That is zero, not a
 * lost capture. `shareCount` is blank on the same page even though the web
 * detail never renders a share counter, so a blank share count stays unknown
 * instead of being invented.
 */
function stateCount(raw: string | undefined, blankMeansZero: boolean): number | undefined {
  if (typeof raw !== "string") return undefined;
  if (blankMeansZero && raw.trim() === "") return 0;
  return parseCompactCount(raw);
}

function stateStats(note: XhsStateNote | null): XhsPostStats | undefined {
  const info = note?.interactInfo;
  if (!info || typeof info !== "object") return undefined;
  const stats: XhsPostStats = {};
  const reactions = stateCount(info.likedCount, true);
  const comments = parseCompactCount(info.commentCount);
  const shares = parseCompactCount(info.shareCount);
  const collects = stateCount(info.collectedCount, true);
  if (reactions !== undefined) stats.reactions = reactions;
  if (comments !== undefined) stats.comments = comments;
  if (shares !== undefined) stats.shares = shares;
  if (collects !== undefined) stats.collects = collects;
  return Object.keys(stats).length > 0 ? stats : undefined;
}

type XhsPostStats = PostStats;

function cardAuthor(element: HTMLElement): Author {
  const link =
    element.querySelector<HTMLAnchorElement>('a[href*="/user/profile/"]') ??
    element.querySelector<HTMLAnchorElement>('a[href*="/user/"]');
  // The hover overlay of a video note contains `<p class="name playback-name">
  // 倍速</p>`. A bare `.name` selector matches that control and renames the
  // author to "倍速" as soon as the pointer crosses the card.
  const nameNode =
    element.querySelector<HTMLElement>(
      ".author .name:not(.playback-name), .author-wrapper .name:not(.playback-name)",
    ) ??
    element.querySelector<HTMLElement>(
      '[class*="author"] [class*="name"]:not(.playback-name):not([class*="playback"])',
    );
  const name = (nameNode?.textContent ?? link?.textContent ?? "").trim();
  let handle: string | undefined;
  if (link) {
    const match = new URL(link.href).pathname.match(/\/user\/profile\/([^/]+)/);
    handle = match?.[1];
  }
  const avatar = element.querySelector<HTMLImageElement>('.author img, .avatar img, img[class*="avatar"]')?.currentSrc;
  return {
    name: name || handle || "Unknown",
    handle,
    url: link?.href ? `https://www.xiaohongshu.com${new URL(link.href).pathname}` : undefined,
    avatar: safeHttpUrl(avatar) ?? undefined,
    id: handle,
  };
}

function countIn(element: HTMLElement, selectors: string[]): number | undefined {
  for (const selector of selectors) {
    const node = element.querySelector<HTMLElement>(selector);
    const value = parseCompactCount(node?.textContent ?? "");
    if (value !== undefined) return value;
  }
  return undefined;
}

/** True when a visible counter is rendered in rounded magnitude notation ("1.2 万"). */
function hasMagnitudeCount(raw: string | null | undefined): boolean {
  return /\d[\d,]*(?:\.\d+)?\s*(?:[KkMmBbWw]|千|萬|万|億|亿)\+?/.test(normalizeWhitespace(raw ?? ""));
}

/** Same selector precedence as countIn, also saying whether that text was rounded. */
function roundedCountIn(element: HTMLElement, selectors: string[]): boolean {
  for (const selector of selectors) {
    const text = element.querySelector<HTMLElement>(selector)?.textContent ?? "";
    if (parseCompactCount(text) === undefined) continue;
    return hasMagnitudeCount(text);
  }
  return false;
}

/**
 * The state's lastUpdateTime is a real edit timestamp. It is safe to surface
 * as the boolean `edited` only when it is later than the publish time; no
 * label is fabricated.
 */
function stateWasEdited(note: XhsStateNote | null): boolean {
  const time = Number(note?.time);
  const updated = Number(note?.lastUpdateTime);
  return Number.isFinite(time) && Number.isFinite(updated) &&
    time >= 1_000_000_000_000 && updated > time;
}

/** The note card renders its counters in hashed wrapper classes. */
const CARD_STAT_SELECTORS = {
  reactions: ['[class*="like-wrapper"]', '[class*="like-wrapper"] .count', '[class*="like"] .count'],
  comments: ['[class*="comment-wrapper"]', '[class*="comment-wrapper"] .count'],
  shares: ['[class*="share-wrapper"]', '[class*="share-wrapper"] .count'],
} as const;

function statsOf(element: HTMLElement): PostStats | undefined {
  const stats: PostStats = {};
  const reactions = countIn(element, [...CARD_STAT_SELECTORS.reactions]);
  const comments = countIn(element, [...CARD_STAT_SELECTORS.comments]);
  const shares = countIn(element, [...CARD_STAT_SELECTORS.shares]);
  if (reactions !== undefined) stats.reactions = reactions;
  if (comments !== undefined) stats.comments = comments;
  if (shares !== undefined) stats.shares = shares;
  return Object.keys(stats).length > 0 ? stats : undefined;
}

/** The text trailing an XHS "展开" truncation affordance. */
const CARD_TRUNCATION_SUFFIX = /(?:\s*(?:…+|\.{3,}|展开|展開|展开全文|展開全文|全文|更多|more))+\s*$/i;

/** The complete copy held by the already-ID-matched note state. */
function stateCardText(note: XhsStateNote | null): string {
  if (!note) return "";
  const title = normalizeWhitespace(typeof note.title === "string" ? note.title : "");
  const description = normalizeWhitespace(typeof note.desc === "string" ? note.desc : "");
  return [title, description && description !== title ? description : ""].filter(Boolean).join("\n");
}

/**
 * Keep the rendered card copy unless the matching state proves it is empty
 * or a clipped prefix. This recovers a missing title and the description the
 * card grid never renders, without replacing a visibly translated caption
 * with the state's different source-language wording.
 */
function preferStateCardText(visible: string, note: XhsStateNote | null): string {
  const full = stateCardText(note);
  if (!full) return visible;
  const current = normalizeWhitespace(visible);
  if (!current) return full;
  const prefix = current.replace(CARD_TRUNCATION_SUFFIX, "").trim();
  if (!prefix) return visible;
  const compact = (value: string) => value.replace(/\s+/g, "");
  return compact(full).startsWith(compact(prefix)) && compact(full).length > compact(prefix).length
    ? full
    : visible;
}

function cardText(element: HTMLElement, author: Author, note: XhsStateNote | null = null): string {
  const titleNode = element.querySelector<HTMLElement>(".title span, .title, [class*='title'] span");
  const title = titleNode?.textContent?.trim();
  // An explicitly empty title slot is missing copy, not a reason to fall back
  // to the author/counter chrome before consulting the matching state.
  const visible = titleNode && !title ? "" : title || genericText(
    (() => {
      // Hover overlays ("倍速") and app-promo chrome can be injected into a card;
      // never let them become the post text.
      const clone = element.cloneNode(true) as HTMLElement;
      clone
        .querySelectorAll(
          '.xhs-note-hover-preview, [class*="hover-preview"], .playback-name, [class*="playback"], .xhs-rednote-sidebar, [class*="download-attribution"]',
        )
        .forEach((node) => node.remove());
      return clone;
    })(),
    author.name,
  );
  return preferStateCardText(visible, note);
}


export { balancedObjectAt, sanitizeLooseJson, readStateNote, stateIsVideo, httpsUrl, stateImageUrl, xhsAssetId, xhsVariantArea, xhsVariantRank, dedupeXhsMedia, stateMedia, stateAuthorFields, stateCount, stateStats, cardAuthor, countIn, statsOf, cardText, hasMagnitudeCount, roundedCountIn, stateWasEdited, CARD_STAT_SELECTORS };
export type { XhsStateImage, XhsStateNote, XhsPostStats };
