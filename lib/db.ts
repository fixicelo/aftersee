import { normalizeAuthorKey } from "./author";
import { canonicalFacebookUrl, makePostId } from "./canonical";
import { hashString } from "./hash";
import { mediaDedupeKey } from "./media";
import { openDatabase, requestToPromise, transactionDone } from "./idb";
import {
  isFacebookDerivedGrowth,
  sameFacebookAuthor,
  sameFacebookContent,
} from "./reconcile";
import { PLATFORM_LIST } from "./platforms";
import {
  isThreadsLoginWallName,
  makeProfileId,
  repairProfileBio,
  repairProfileAvatar,
  repairProfileName,
} from "./profiles";
import { startsAnotherEncounter } from "./sightings";
import { fnv1a, RESURFACE_AFTER_DAYS } from "./resurface";
import { safeHttpUrl } from "./url";
import type {
  Author,
  CapturedPost,
  CapturedProfile,
  Collection,
  DayCount,
  LinkPreview,
  MediaRef,
  Platform,
  PostDraft,
  ProfileDraft,
  QuotedRef,
  ReactionCount,
  SavedSearch,
  UpsertResult,
} from "./types";
import { repairPostRecord, type RepairReport } from "./maintenance";
import {
  DEFAULT_COLLECTION_ID,
  MAX_COLLECTIONS,
  MAX_SAVED_SEARCHES,
  normalizeCollection,
  normalizeSavedSearch,
} from "./collections";
import {
  addImportTrim,
  emptyImportTrimReport,
  MAX_IMPORT_POSTS,
  MAX_TAGS,
  MAX_TEXT_LENGTH,
  authorsConflict,
  isCommentPermalink,
  isPlaceholderAuthorName,
  isRawIsoTimestamp,
  mergeStats,
  normalizeDraft,
  normalizeMetaEntry,
  normalizeProfileDraft,
  normalizeStoredProfile,
  normalizeStoredPost,
  normalizeStoredPostWithReport,
  normalizeTagList,
  parsePostedAt,
  type ImportTrimReport,
  type MetaEntry,
} from "./validate";

const DB_NAME = "aftersee";
export const ARCHIVE_CHANNEL = "aftersee";
/**
 * Schema version. Stores are created on first open and reused when the
 * connection is reopened.
 */
const DB_VERSION = 7;

export const STORE_POSTS = "posts";
export const STORE_PROFILES = "profiles";
export const STORE_META = "meta";
export const STORE_COLLECTIONS = "collections";
export const STORE_SEARCHES = "searches";
export const STORE_MEDIA = "media";

let connection: Promise<IDBDatabase> | null = null;

/**
 * All mutations are serialised inside this JS context. IndexedDB transactions
 * alone cannot protect the read → merge → write pattern across independent
 * calls from the library and the capture pipeline.
 */
let mutationChain: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = mutationChain.then(task, task);
  mutationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function upgrade(db: IDBDatabase) {
  if (!db.objectStoreNames.contains(STORE_POSTS)) {
    const posts = db.createObjectStore(STORE_POSTS, { keyPath: "id" });
    posts.createIndex("capturedAt", "capturedAt");
    posts.createIndex("lastSeenAt", "lastSeenAt");
    posts.createIndex("platform", "platform");
    posts.createIndex("kind", "kind");
    posts.createIndex("authorKey", "authorKey");
    posts.createIndex("platformCapturedAt", ["platform", "capturedAt"]);
  }
  if (!db.objectStoreNames.contains(STORE_PROFILES)) {
    const profiles = db.createObjectStore(STORE_PROFILES, { keyPath: "id" });
    profiles.createIndex("lastSeenAt", "lastSeenAt");
    profiles.createIndex("platform", "platform");
    profiles.createIndex("viewMs", "viewMs");
  }
  if (!db.objectStoreNames.contains(STORE_META)) {
    db.createObjectStore(STORE_META, { keyPath: "key" });
  }
  if (!db.objectStoreNames.contains(STORE_COLLECTIONS)) {
    const collections = db.createObjectStore(STORE_COLLECTIONS, { keyPath: "id" });
    collections.createIndex("updatedAt", "updatedAt");
  }
  if (!db.objectStoreNames.contains(STORE_SEARCHES)) {
    const searches = db.createObjectStore(STORE_SEARCHES, { keyPath: "id" });
    searches.createIndex("updatedAt", "updatedAt");
  }
  // Locally captured video-frame snapshots live in a budgeted, LRU-evicted
  // store; remote images are never copied here.
  if (!db.objectStoreNames.contains(STORE_MEDIA)) {
    const media = db.createObjectStore(STORE_MEDIA, { keyPath: "key" });
    media.createIndex("lastOpenedAt", "lastOpenedAt");
    media.createIndex("createdAt", "createdAt");
  }
}

export function getDatabase(): Promise<IDBDatabase> {
  if (!connection) {
    connection = openDatabase(DB_NAME, DB_VERSION, upgrade)
      .then(async (db) => {
        // A version change (extension update) or an unexpected close must not
        // leave a closed handle cached forever.
        db.onversionchange = () => {
          db.close();
          connection = null;
        };
        db.onclose = () => {
          connection = null;
        };
        return db;
      })
      .catch((error) => {
        connection = null;
        throw error;
      });
  }
  return connection;
}

export function closeDatabase(): void {
  connection?.then((db) => db.close()).catch(() => undefined);
  connection = null;
}

function notifyChange(): void {
  try {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(ARCHIVE_CHANNEL);
    channel.postMessage({ type: "posts-changed" });
    channel.close();
  } catch {
    // BroadcastChannel is best-effort; the library also reloads on focus.
  }
}

/**
 * A later capture often lacks a handle/avatar; never let that erase one.
 * Identity flows from the more complete author to the less complete one only:
 * a record whose author name is missing/"Unknown" can never rename, re-handle
 * or re-avatar a record whose author is known.
 */
function mergeAuthor(existing: Author, incoming: Author): Author {
  const existingNamed = !isPlaceholderAuthorName(existing.name);
  const incomingNamed = !isPlaceholderAuthorName(incoming.name);
  if (existingNamed && !incomingNamed) return { ...existing };
  if (!existingNamed && incomingNamed) return { ...incoming };
  if (!existingNamed && !incomingNamed) return { ...existing };
  const next: Author = { ...existing };
  if (incoming.name) next.name = incoming.name;
  if (incoming.handle) next.handle = incoming.handle;
  if (incoming.url) next.url = incoming.url;
  if (incoming.avatar) next.avatar = incoming.avatar;
  if (incoming.id) next.id = incoming.id;
  if (incoming.followers != null) next.followers = Math.max(next.followers ?? 0, incoming.followers);
  if (incoming.followersLabel) next.followersLabel = incoming.followersLabel;
  if (incoming.verified === true) next.verified = true;
  return next;
}

/**
 * YouTube's video id is the post: a search card and a watch page for the same
 * id are one video even when the search byline names a collab
 * ("Channel A and Channel B") and the watch page names the owning
 * channel ("Example Channel"). Never split a video into a `~dup~` row over
 * that author-name difference.
 */
function sameCanonicalYoutube(
  existing: { platform: Platform; externalId: string; idQuality?: string },
  incoming: { platform: Platform; externalId: string; idQuality?: string },
): boolean {
  return (
    existing.platform === "youtube" &&
    incoming.platform === "youtube" &&
    existing.idQuality === "canonical" &&
    incoming.idQuality === "canonical" &&
    existing.externalId === incoming.externalId
  );
}

function isKeyedAuthor(author: Author): boolean {
  return Boolean(author.handle || author.id || author.url);
}

/**
 * For a YouTube id collision, prefer the channel-keyed author (handle/id/url)
 * as identity over a bare byline name, while keeping any extra fields the
 * other side had (avatar, verified, followers, …).
 */
function reconcileYoutubeAuthor(existing: Author, incoming: Author): Author {
  const existingKeyed = isKeyedAuthor(existing);
  const incomingKeyed = isKeyedAuthor(incoming);
  if (existingKeyed === incomingKeyed) return mergeAuthor(existing, incoming);
  const keyed = existingKeyed ? existing : incoming;
  const bare = existingKeyed ? incoming : existing;
  return mergeAuthor(bare, keyed);
}

/** Union of two string lists (topics, coauthors), de-duplicated and capped. */
function mergeStringList(
  existing: string[] | undefined,
  incoming: string[] | undefined,
  max: number,
): string[] | undefined {
  const merged = Array.from(new Set([...(existing ?? []), ...(incoming ?? [])])).slice(0, max);
  return merged.length > 0 ? merged : undefined;
}

/**
 * Deterministic alias id for a capture that reuses another author's external
 * id (two different authors' posts both came back keyed on the
 * same status id). The first record keeps the canonical id; the conflicting
 * post is stored beside it under `<externalId>~dup~<hash of author>` so
 * repeated captures of the same conflicting author update their own record,
 * and neither author's body/quote/stats can blend into the other.
 */
export function conflictAliasExternalId(platform: Platform, externalId: string, author: Author): string {
  const base = externalId.slice(0, 200);
  const key = normalizeAuthorKey(author);
  return `${base}~dup~${hashString(`${platform}:${externalId}:${key}`)}`;
}

function aliasPostId(platform: Platform, externalId: string, author: Author): string {
  return makePostId(platform, conflictAliasExternalId(platform, externalId, author));
}

function cleanPosted(q: { postedAt?: number | null; postedLabel?: string | null }): {
  postedAt: number | null;
  postedLabel: string | null;
} {
  const fromLabel = isRawIsoTimestamp(q.postedLabel) ? parsePostedAt(q.postedLabel) : null;
  const label = isRawIsoTimestamp(q.postedLabel) ? null : q.postedLabel ?? null;
  return { postedAt: q.postedAt ?? fromLabel ?? null, postedLabel: label };
}

function usableExistingUrl(url: string | null | undefined, platform: Platform): boolean {
  if (!url) return false;
  if (isCommentPermalink(url, platform)) return false;
  if (/\/analytics\/?$/i.test(url)) return false;
  return true;
}

/** A URL that only exists as a share-tracking variant of the post's real link. */
function isShareTrackingUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.searchParams.has("stack_idx") || parsed.searchParams.get("s") === "fb_shorts_profile";
  } catch {
    return false;
  }
}

function mergeContext(existing: CapturedPost["context"], incoming: PostDraft["context"]): CapturedPost["context"] {
  if (incoming.surface === "unknown") return existing;
  return {
    ...existing,
    ...incoming,
    sourceName: incoming.sourceName ?? existing.sourceName,
    sourceUrl: incoming.sourceUrl ?? existing.sourceUrl,
    siteName: incoming.siteName ?? existing.siteName,
  };
}

/** Keep the longer of two optional strings; ties keep the existing one. */
function longerText(existing: string | undefined, incoming: string | undefined): string | undefined {
  return (incoming ?? "").length > (existing ?? "").length ? incoming : existing;
}

/** Link-card metadata merges field by field: a later read may lose some parts. */
function mergeLinkPreview(
  existing: LinkPreview | undefined,
  incoming: LinkPreview | undefined,
): LinkPreview | undefined {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const merged: LinkPreview = {
    title: longerText(existing.title, incoming.title),
    description: longerText(existing.description, incoming.description),
    siteName: incoming.siteName ?? existing.siteName,
    image: incoming.image ?? existing.image,
  };
  return merged.title || merged.description || merged.siteName || merged.image ? merged : undefined;
}

/**
 * A quote is a snapshot: keep the richest version we have seen. A later render
 * that lost the embedded card (login wall, lazy load) must not erase it.
 */
/**
 * Older X extraction glued the quoted author's header lines ("Name", "@handle")
 * onto the quoted text. When the same quote is later captured with just its
 * body, strip that header from the stale copy so it cannot win on length.
 */
function quotedBodyWithoutAuthorHeader(text: string, author: Author | undefined): string {
  const lines = text.split(/\r?\n/);
  const name = author?.name?.trim() ?? "";
  const handle = author?.handle?.trim() ?? "";
  let start = 0;
  while (start < lines.length && start < 3) {
    const line = lines[start].trim();
    if (line && (line === name || (handle !== "" && line.toLowerCase() === `@${handle}`.toLowerCase()))) {
      start++;
      continue;
    }
    break;
  }
  if (start === 0 || start >= lines.length) return text;
  return lines.slice(start).join("\n").trim();
}

interface TranslatedText {
  text: string;
  translatedFrom?: string;
  sourceText?: string;
  lang?: string;
}

function longestText(...values: Array<string | undefined>): string | undefined {
  let longest: string | undefined;
  for (const value of values) {
    if (value && (!longest || value.length > longest.length)) longest = value;
  }
  return longest;
}

/**
 * Re-capturing one post must not turn its translation into an either/or
 * choice. When only one side is translated, its `text` is the translation and
 * the untranslated side is the original text — even when the original happens
 * to be longer. Keep both, and let only the longer original win its slot.
 * When neither side is translated, keep the old longest-text rule.
 */
function mergeCapturedText(first: TranslatedText, next: TranslatedText): TranslatedText {
  const firstTranslated = Boolean(first.translatedFrom);
  const nextTranslated = Boolean(next.translatedFrom);
  if (firstTranslated && !nextTranslated) {
    return {
      text: first.text,
      ...(first.translatedFrom ? { translatedFrom: first.translatedFrom } : {}),
      sourceText: longestText(first.sourceText, first.text === next.text ? undefined : next.text, next.sourceText),
      ...(first.lang ? { lang: first.lang } : {}),
    };
  }
  if (!firstTranslated && nextTranslated) {
    return {
      text: next.text,
      ...(next.translatedFrom ? { translatedFrom: next.translatedFrom } : {}),
      sourceText: longestText(next.sourceText, next.text === first.text ? undefined : first.text, first.sourceText),
      ...(next.lang ? { lang: next.lang } : {}),
    };
  }
  if (firstTranslated && nextTranslated) {
    // Two rendered translations may target different languages. Keep the
    // longer one together with its matching label, and keep the best original.
    const chosen = next.text.length >= first.text.length ? next : first;
    return {
      text: chosen.text,
      ...(chosen.translatedFrom ? { translatedFrom: chosen.translatedFrom } : {}),
      sourceText: longestText(next.sourceText, first.sourceText),
      ...(chosen.lang ? { lang: chosen.lang } : {}),
    };
  }
  return {
    text: next.text.length >= first.text.length ? next.text : first.text,
    sourceText: longestText(next.sourceText, first.sourceText),
    lang: next.lang ?? first.lang,
  };
}

function preferQuoted(
  existing: QuotedRef | null | undefined,
  incoming: QuotedRef | null | undefined,
): QuotedRef | null {
  if (!incoming) return existing ?? null;
  if (!existing) return incoming;
  const score = (q: QuotedRef) => q.text.length + q.media.length * 50 + (q.url ? 10 : 0);
  const better = score(incoming) >= score(existing) ? incoming : existing;
  const other = better === incoming ? existing : incoming;
  const posted = cleanPosted(existing);
  const otherPosted = cleanPosted(incoming);
  const betterUrl = usableExistingUrl(better.url, better.platform) ? better.url : null;
  const otherUrl = usableExistingUrl(other.url, better.platform) ? other.url : null;
  const strippedBetter = quotedBodyWithoutAuthorHeader(better.text, better.author);
  const strippedOther = quotedBodyWithoutAuthorHeader(other.text, other.author);
  const mergedText = mergeCapturedText(other, better);
  let text = mergedText.text;
  if (strippedBetter.length > 0 && strippedBetter === other.text.trim()) text = strippedBetter;
  else if (strippedOther.length > 0 && strippedOther === better.text.trim()) text = strippedOther;
  else if (strippedBetter.length > 0 && strippedBetter === strippedOther) text = strippedBetter;
  return {
    ...other,
    ...better,
    // Quoted snapshots of two different people never merge their author block:
    // the richer snapshot's author wins outright.
    author: authorsConflict(other.author, better.author)
      ? { ...better.author }
      : mergeAuthor(other.author, better.author),
    text,
    media: mergeMedia(existing.media, incoming.media, 6),
    url: betterUrl ?? otherUrl ?? null,
    externalId: better.externalId ?? other.externalId,
    postedAt: posted.postedAt ?? otherPosted.postedAt ?? null,
    postedLabel: posted.postedLabel ?? otherPosted.postedLabel ?? null,
    lang: mergedText.lang,
    translatedFrom: mergedText.translatedFrom,
    sourceText: mergedText.sourceText,
    stats: mergeStats(other.stats, better.stats),
    topics: mergeStringList(other.topics, better.topics, 20),
    unavailable: better.unavailable === true ? true : other.unavailable,
  };
}

const CHROME_LINE =
  /^(?:show more|show less|显示更多|顯示更多|展开|展開|收起|倍速|更多|查看更多|发现更多|發現更多|发现更多精彩内容|相關推薦|相关推荐|view more|see more|unknown|…|\.{3})$/i;

function chromeOnly(text: string): boolean {
  const lines = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  return lines.every((line) => CHROME_LINE.test(line) || /^在 ?rednote ?App/i.test(line));
}

function withoutChrome(text: string): string {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !CHROME_LINE.test(line))
    .join("\n");
}

/**
 * Union media across captures using the same stable identity the adapters use
 * (`mediaDedupeKey`: pathname for most CDNs, Reddit media id for redd.it).
 * Volatile query churn (`_nc_gid`, `_nc_ohc`, ...), sized variants and Reddit's
 * `i.redd.it` vs `preview.redd.it` pair therefore collapse to one entry. The
 * earlier entry always wins so a signed/observed URL is never replaced.
 */
function mergeMedia(first: MediaRef[], next: MediaRef[], limit = Number.POSITIVE_INFINITY): MediaRef[] {
  const byKey = new Map<string, MediaRef>();
  for (const items of [first, next]) {
    for (const item of items) {
      const youtube = youtubeThumbnail(item.url);
      const key = youtube ? youtube.key : mediaDedupeKey(item.url);
      const previous = byKey.get(key);
      if (!previous) {
        byKey.set(key, item);
      } else if (youtube && youtube.rank > (youtubeThumbnail(previous.url)?.rank ?? 0)) {
        // Same artwork in another rendition: upgrade the stored placeholder to
        // the largest poster without changing the union's order.
        byKey.set(key, item);
      }
    }
  }
  return Array.from(byKey.values()).slice(0, limit);
}

/**
 * YouTube serves one piece of artwork in several renditions
 * (`/vi/<id>/hq720.jpg`, `maxresdefault.jpg`, …). They are the same poster for
 * the same video, so collapse them on the video id and prefer the largest.
 */
function youtubeThumbnail(url: string): { key: string; rank: number } | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = /^\/vi(?:_webp)?\/([A-Za-z0-9_-]{6,})\/([A-Za-z0-9_]+)\.(?:jpe?g|png|webp|gif|avif)$/i.exec(
    path,
  );
  if (!match) return null;
  const variant = (match[2] ?? "").toLowerCase();
  const rank =
    variant === "maxresdefault"
      ? 60
      : variant === "sddefault"
        ? 50
        : variant === "hq720"
          ? 45
          : variant === "hqdefault"
            ? 40
            : variant === "mqdefault"
              ? 30
              : variant === "default"
                ? 20
                : 0;
  return { key: `youtube:${match[1]}`, rank };
}

/** Keep only YouTube posters that belong to this record's own video. */
function ownYoutubePosters(media: MediaRef[], externalId: string): MediaRef[] {
  const own = `youtube:${externalId}`;
  return media.filter((item) => {
    const poster = youtubeThumbnail(item.url);
    return poster === null || poster.key === own;
  });
}

/**
 * Keep a watch record's thumbnails tied to its own video. A record without a
 * poster receives the deterministic poster for its id.
 */
function repairYoutubePosters(post: CapturedPost): CapturedPost {
  if (post.platform !== "youtube" || post.media.length === 0) return post;
  let media = ownYoutubePosters(post.media, post.externalId);
  if (media.length === 0 && post.kind === "video") {
    media = [{ url: `https://i.ytimg.com/vi/${post.externalId}/hqdefault.jpg`, kind: "image" }];
  }
  if (media.length === post.media.length && media.every((item, index) => item === post.media[index])) {
    return post;
  }
  return { ...post, media, hasMedia: media.length > 0 };
}

/**
 * A merge is not automatically a new encounter: within the 30-minute gap it
 * only refreshes the same sighting. `lastSeenAt` is always advanced to now,
 * so the gap is measured from the latest observation, not the first visit.
 */
function sightingsAfter(existing: CapturedPost, at: number): number {
  return startsAnotherEncounter(existing.lastSeenAt, at) ? existing.sightings + 1 : existing.sightings;
}

function mergePost(existing: CapturedPost, incoming: PostDraft, now: number): CapturedPost {
  // A detail page (or a hover overlay) can re-read the same card with page
  // chrome instead of content: "Show more", "倍速", "发现更多". Never let that
  // replace text, media or the author of a record that already has content.
  const cleaned = withoutChrome(incoming.text);
  const incomingIsChrome = incoming.text.trim().length > 0 && chromeOnly(incoming.text);
  const hasExistingText = existing.text.trim().length > 0;
  if (incomingIsChrome && hasExistingText) {
    return {
      ...existing,
      adSignals: Array.from(new Set([...(existing.adSignals ?? []), ...(incoming.adSignals ?? [])])).slice(0, 8),
      lastSeenAt: now,
      sightings: sightingsAfter(existing, now),
      version: 1,
    };
  }

  let mergedMedia = mergeMedia(existing.media, incomingIsChrome ? [] : incoming.media, 12);
  if (incoming.platform === "youtube") {
    // The union above cannot tell that a /vi/<id>/ poster belongs to another
    // video. Once we know this record's video, drop a poster from a previous
    // SPA capture instead of letting it sit before the new correct poster.
    mergedMedia = ownYoutubePosters(mergedMedia, incoming.externalId);
  }

  const candidateText = incomingIsChrome ? incoming.text : cleaned || incoming.text;
  // "Photo post" is the placeholder a caption-less Facebook card invents. A
  // later dedicated extractor (a Reels tile has no caption at all) must be
  // able to clear it: otherwise the longer placeholder always wins the merge.
  const existingIsPlaceholder = /^photo post$/i.test(existing.text.trim());
  const mergedPostText = mergeCapturedText(
    existingIsPlaceholder ? { ...existing, text: "" } : existing,
    { ...incoming, text: candidateText },
  );

  const incomingAuthor = incoming.author.name.trim();
  const incomingAuthorIsChrome = /^(?:unknown|倍速)$/i.test(incomingAuthor);
  const author = incomingAuthorIsChrome && existing.author.name.trim() !== ""
    ? existing.author
    : mergeAuthor(existing.author, incoming.author);

  const adSignals = Array.from(new Set([...(existing.adSignals ?? []), ...(incoming.adSignals ?? [])])).slice(0, 8);
  const existingPosted = cleanPosted(existing);
  const incomingPosted = cleanPosted(incoming);
  const kind = incoming.kind !== "unknown" ? incoming.kind : existing.kind;
  const idQuality =
    existing.idQuality === "canonical" || incoming.idQuality === "canonical" ? "canonical" : "derived";
  // Prefer the URL we already observed (often signed, as with XHS `xsec_token`)
  // unless the stored one is unusable (an analytics screen or a comment link)
  // or is only a share-tracking variant (Facebook Reels tiles arrive as
  // `?s=fb_shorts_profile&stack_idx=0`; a later read has the canonical link).
  const url = usableExistingUrl(existing.url, existing.platform) &&
    !(isShareTrackingUrl(existing.url) && incoming.url)
    ? existing.url
    : incoming.url ?? existing.url ?? null;
  // Facebook's observed URL is decorated with short-lived signatures. Replace
  // it with the canonical form whenever a later read supplies one; the old
  // "keep the observed URL" rule is still required for XHS xsec_token links.
  const mergedUrl =
    existing.platform === "facebook"
      ? canonicalFacebookUrl(incoming.url) ?? canonicalFacebookUrl(existing.url) ?? url
      : url;
  const mergedShareUrl =
    existing.platform === "facebook"
      ? canonicalFacebookUrl(incoming.shareUrl) ??
        canonicalFacebookUrl(incoming.url) ??
        canonicalFacebookUrl(existing.shareUrl) ??
        existing.shareUrl ??
        incoming.shareUrl ??
        null
      : existing.shareUrl ?? incoming.shareUrl ?? null;

  return {
    ...existing,
    ...incoming,
    id: existing.id,
    externalId: existing.externalId,
    idQuality,
    kind,
    author,
    authorKey: normalizeAuthorKey(author),
    text: mergedPostText.text.slice(0, 12_000),
    media: mergedMedia,
    url: mergedUrl,
    shareUrl: mergedShareUrl,
    postedAt: existingPosted.postedAt ?? incomingPosted.postedAt ?? null,
    postedLabel: existingPosted.postedLabel ?? incomingPosted.postedLabel ?? null,
    context: mergeContext(existing.context, incoming.context),
    stats: mergeStats(existing.stats, incoming.stats),
    quoted: preferQuoted(existing.quoted, incoming.quoted),
    replyToPost: preferQuoted(existing.replyToPost, incoming.replyToPost),
    outboundUrl: incoming.outboundUrl ?? existing.outboundUrl ?? null,
    lang: mergedPostText.lang,
    description:
      (incoming.description ?? "").length > (existing.description ?? "").length
        ? incoming.description
        : existing.description,
    durationSec: incoming.durationSec ?? existing.durationSec,
    edited: existing.edited === true || incoming.edited === true ? true : undefined,
    translatedFrom: mergedPostText.translatedFrom,
    sourceText: mergedPostText.sourceText,
    topics: mergeStringList(existing.topics, incoming.topics, 20),
    source: incoming.source ?? existing.source,
    audio: incoming.audio ?? existing.audio,
    coauthors: mergeStringList(existing.coauthors, incoming.coauthors, 5),
    audience: incoming.audience ?? existing.audience,
    location: incoming.location ?? existing.location,
    linkPreview: mergeLinkPreview(existing.linkPreview, incoming.linkPreview),
    subtype: incoming.subtype ?? existing.subtype,
    pollOptions: incoming.pollOptions?.length ? incoming.pollOptions : existing.pollOptions,
    articleTitle: incoming.articleTitle ?? existing.articleTitle,
    flair: incoming.flair ?? existing.flair,
    nsfw: existing.nsfw === true || incoming.nsfw === true ? true : undefined,
    spoiler: existing.spoiler === true || incoming.spoiler === true ? true : undefined,
    paywalled: existing.paywalled === true || incoming.paywalled === true ? true : undefined,
    saved: existing.saved,
    tags: existing.tags,
    isAd: existing.isAd || incoming.isAd === true,
    isForum: existing.isForum || incoming.isForum === true,
    hasMedia: existing.hasMedia || mergedMedia.length > 0,
    adSignals,
    capturedAt: existing.capturedAt,
    lastSeenAt: now,
    sightings: sightingsAfter(existing, now),
    viewMs: existing.viewMs ?? 0,
    views: existing.views ?? 0,
    lastViewedAt: existing.lastViewedAt ?? 0,
    version: 1,
  };
}

const REWRITE_WINDOW_MS = 5 * 60_000;
/**
 * How recently an older Facebook derived record must have been seen for a
 * growth-shaped re-capture to fold into its newer derived id. The engine
 * re-enqueues a card seconds after it loads lazily or its caption grows; a
 * much later capture is left alone unless a canonical permalink proves it is
 * the same post.
 */
const DERIVED_GROWTH_WINDOW_MS = 10 * 60_000;
const STAT_FIELDS = ["reactions", "comments", "shares", "reposts", "views", "collects", "quotes", "heat"] as const;

/** True when the incoming card renders a reaction counter the record lacks. */
function reactionTypesGained(
  existing: ReactionCount[] | undefined,
  incoming: ReactionCount[] | undefined,
): boolean {
  if (!incoming?.length) return false;
  if (!existing?.length) return true;
  const known = new Map(existing.map((entry) => [entry.label.normalize("NFKC").toLowerCase(), entry.count]));
  return incoming.some((entry) => {
    const previous = known.get(entry.label.normalize("NFKC").toLowerCase());
    return previous === undefined || entry.count > previous;
  });
}

/**
 * A later sighting can reveal structured metadata the first card did not
 * render yet (a link preview, a subtype, poll choices, a description, a
 * language or flag). These are gap-filling improvements just like
 * `gainedStats` and must not be swallowed by the 5-minute rewrite window.
 */
function metadataGained(existing: CapturedPost, incoming: PostDraft): boolean {
  if (!existing.description && incoming.description) return true;
  if (existing.durationSec == null && incoming.durationSec != null) return true;
  if (incoming.edited === true && existing.edited !== true) return true;
  if (!existing.lang && incoming.lang) return true;
  if (!existing.translatedFrom && incoming.translatedFrom) return true;
  if (!existing.sourceText && incoming.sourceText) return true;
  // A translated render and an original render are two halves of one record.
  // A recapture that fills the other half is progress even when its visible
  // text is shorter than what is already stored in the main text slot.
  if (
    existing.translatedFrom &&
    incoming.translatedFrom &&
    ((incoming.sourceText ?? "").length > (existing.sourceText ?? "").length ||
      incoming.text.length > existing.text.length + 20)
  ) {
    return true;
  }
  if (
    existing.translatedFrom &&
    !incoming.translatedFrom &&
    incoming.text.length > (existing.sourceText ?? "").length
  ) {
    return true;
  }
  if (!existing.topics?.length && incoming.topics?.length) return true;
  if (!existing.source && incoming.source) return true;
  if (!existing.audio && incoming.audio) return true;
  if (!existing.coauthors?.length && incoming.coauthors?.length) return true;
  if (!existing.audience && incoming.audience) return true;
  if (!existing.location && incoming.location) return true;
  if (!existing.linkPreview && incoming.linkPreview) return true;
  if (incoming.subtype && existing.subtype !== incoming.subtype) return true;
  if (!existing.pollOptions?.length && incoming.pollOptions?.length) return true;
  if (!existing.articleTitle && incoming.articleTitle) return true;
  if (!existing.flair && incoming.flair) return true;
  if (incoming.nsfw === true && existing.nsfw !== true) return true;
  if (incoming.spoiler === true && existing.spoiler !== true) return true;
  if (incoming.paywalled === true && existing.paywalled !== true) return true;
  if (incoming.author.followers != null && existing.author.followers == null) return true;
  if (!existing.author.followersLabel && incoming.author.followersLabel) return true;
  if (incoming.quoted) {
    if (!existing.quoted) return true;
    if (!existing.quoted.lang && incoming.quoted.lang) return true;
    if (!existing.quoted.translatedFrom && incoming.quoted.translatedFrom) return true;
    if (!existing.quoted.sourceText && incoming.quoted.sourceText) return true;
    if (!existing.quoted.stats && incoming.quoted.stats) return true;
    if (!existing.quoted.topics?.length && incoming.quoted.topics?.length) return true;
    if (!existing.quoted.url && incoming.quoted.url) return true;
    if (!existing.quoted.postedAt && incoming.quoted.postedAt) return true;
    if (!existing.quoted.postedLabel && incoming.quoted.postedLabel) return true;
    if (!existing.quoted.author?.handle && incoming.quoted.author?.handle) return true;
    if (!existing.quoted.author?.url && incoming.quoted.author?.url) return true;
    if (!existing.quoted.author?.avatar && incoming.quoted.author?.avatar) return true;
    if (
      isPlaceholderAuthorName(existing.quoted.author?.name ?? "") &&
      !isPlaceholderAuthorName(incoming.quoted.author?.name ?? "")
    ) {
      return true;
    }
  }
  if (incoming.replyToPost) {
    if (!existing.replyToPost) return true;
    if (incoming.replyToPost.text.length > existing.replyToPost.text.length) return true;
    if (!existing.replyToPost.sourceText && incoming.replyToPost.sourceText) return true;
    if (!existing.replyToPost.externalId && incoming.replyToPost.externalId) return true;
    if (!existing.replyToPost.lang && incoming.replyToPost.lang) return true;
    if (!existing.replyToPost.stats && incoming.replyToPost.stats) return true;
    if (!existing.replyToPost.url && incoming.replyToPost.url) return true;
    if (!existing.replyToPost.postedAt && incoming.replyToPost.postedAt) return true;
    if (!existing.replyToPost.author?.handle && incoming.replyToPost.author?.handle) return true;
    if (!existing.replyToPost.author?.url && incoming.replyToPost.author?.url) return true;
    if (incoming.replyToPost.media.length > existing.replyToPost.media.length) return true;
    if (
      isPlaceholderAuthorName(existing.replyToPost.author?.name ?? "") &&
      !isPlaceholderAuthorName(incoming.replyToPost.author?.name ?? "")
    ) {
      return true;
    }
  }
  if (!existing.replyToId && incoming.replyToId) return true;
  if (!existing.replyTo?.length && incoming.replyTo?.length) return true;
  // An Explore tile first lands with `sourceName: "Unknown"`; the enriched
  // sighting knows the author. That is a real gain even when every scalar
  // field already matches (the record was enriched on an earlier visit).
  if (
    isPlaceholderAuthorName(existing.context.sourceName) &&
    !isPlaceholderAuthorName(incoming.context.sourceName)
  ) {
    return true;
  }
  return false;
}

/**
 * Merge a batch of drafts into the archive.
 *
 * Rules:
 *  - identity is `platform:externalId` (or a content-derived id);
 *  - text grows within the same role; a translation and its original live in
 *    separate slots so a shorter translation never discards a longer original
 *    (or the other way round);
 *  - media is unioned by stable dedupe key, so carousels seen across scrolls accumulate;
 *  - user edits (saved, tags) are never overwritten;
 *  - a repeat capture inside 5 minutes without material gain is skipped;
 *  - `sightings` counts encounters: a merge adds one only after the gap in
 *    lib/sightings.ts, and the view flush can add one without a merge.
 */
export function upsertPosts(
  drafts: PostDraft[],
  now = Date.now(),
  options: { saved?: boolean } = {},
): Promise<UpsertResult> {
  return serialize(() => upsertPostsInner(drafts, now, options));
}

function mergeDrafts(first: PostDraft, next: PostDraft): PostDraft {
  const media = mergeMedia(first.media, next.media, 12);
  const adSignals = Array.from(new Set([...(first.adSignals ?? []), ...(next.adSignals ?? [])])).slice(0, 8);
  const firstPosted = cleanPosted(first);
  const nextPosted = cleanPosted(next);
  const mergedText = mergeCapturedText(first, next);
  return {
    ...first,
    ...next,
    kind: next.kind !== "unknown" ? next.kind : first.kind,
    idQuality: first.idQuality === "canonical" || next.idQuality === "canonical" ? "canonical" : "derived",
    text: mergedText.text,
    media,
    author: mergeAuthor(first.author, next.author),
    context: next.context.surface !== "unknown" ? mergeContext(first.context, next.context) : first.context,
    url: usableExistingUrl(first.url, first.platform) ? first.url : next.url ?? first.url,
    shareUrl: first.shareUrl ?? next.shareUrl ?? null,
    postedAt: firstPosted.postedAt ?? nextPosted.postedAt ?? null,
    postedLabel: firstPosted.postedLabel ?? nextPosted.postedLabel ?? null,
    stats: mergeStats(first.stats, next.stats),
    quoted: preferQuoted(first.quoted, next.quoted),
    replyToPost: preferQuoted(first.replyToPost, next.replyToPost),
    outboundUrl: next.outboundUrl ?? first.outboundUrl ?? null,
    lang: mergedText.lang,
    description:
      (next.description ?? "").length > (first.description ?? "").length ? next.description : first.description,
    durationSec: next.durationSec ?? first.durationSec,
    edited: first.edited === true || next.edited === true ? true : undefined,
    translatedFrom: mergedText.translatedFrom,
    sourceText: mergedText.sourceText,
    topics: mergeStringList(first.topics, next.topics, 20),
    source: next.source ?? first.source,
    audio: next.audio ?? first.audio,
    coauthors: mergeStringList(first.coauthors, next.coauthors, 5),
    audience: next.audience ?? first.audience,
    location: next.location ?? first.location,
    linkPreview: mergeLinkPreview(first.linkPreview, next.linkPreview),
    subtype: next.subtype ?? first.subtype,
    pollOptions: next.pollOptions?.length ? next.pollOptions : first.pollOptions,
    articleTitle: next.articleTitle ?? first.articleTitle,
    flair: next.flair ?? first.flair,
    nsfw: first.nsfw === true || next.nsfw === true ? true : undefined,
    spoiler: first.spoiler === true || next.spoiler === true ? true : undefined,
    paywalled: first.paywalled === true || next.paywalled === true ? true : undefined,
    isAd: first.isAd === true || next.isAd === true,
    isForum: first.isForum === true || next.isForum === true,
    hasMedia: first.hasMedia === true || next.hasMedia === true || next.media.length > 0,
    adSignals,
    capturedAt: Math.min(first.capturedAt, next.capturedAt),
  };
}

/** The new-row shape for a draft that has never been stored before. */
function newPostRecord(id: string, draft: PostDraft, now: number): CapturedPost {
  return {
    ...draft,
    id,
    text: draft.text.slice(0, MAX_TEXT_LENGTH),
    authorKey: normalizeAuthorKey(draft.author),
    isAd: draft.isAd === true,
    isForum:
      draft.isForum === true ||
      draft.context.surface === "group" ||
      draft.context.surface === "forum" ||
      draft.platform === "reddit",
    hasMedia: draft.media.length > 0,
    adSignals: draft.adSignals ?? [],
    shareUrl: draft.shareUrl ?? null,
    lastSeenAt: now,
    sightings: 1,
    saved: false,
    tags: [],
    viewMs: 0,
    views: 0,
    lastViewedAt: 0,
    version: 1,
  };
}

/**
 * A Facebook feed card without a permalink is stored under a content-derived
 * id. When the same post is opened (dialog, photo viewer, detail page) its
 * canonical permalink arrives and `upsertPosts` would otherwise create a
 * second record. Fold the old derived row into the canonical record: keep the
 * canonical identity/URL, merge content and metadata both ways, and sum the
 * user's reading history so nothing is lost when the derived row is deleted.
 */
function absorbDerivedPost(target: CapturedPost, derived: CapturedPost, now: number): CapturedPost {
  const merged = mergePost(target, derived, now);
  return {
    ...merged,
    saved: target.saved === true || derived.saved === true,
    tags: mergeStringList(target.tags, derived.tags, MAX_TAGS) ?? [],
    viewMs: (target.viewMs ?? 0) + (derived.viewMs ?? 0),
    views: (target.views ?? 0) + (derived.views ?? 0),
    lastViewedAt: Math.max(target.lastViewedAt ?? 0, derived.lastViewedAt ?? 0),
    sightings: (target.sightings ?? 0) + (derived.sightings ?? 0),
    capturedAt: Math.min(target.capturedAt, derived.capturedAt),
    lastSeenAt: Math.max(target.lastSeenAt ?? 0, derived.lastSeenAt ?? 0, now),
    version: 1,
  };
}

/**
 * Is a later sighting materially richer than what is already stored? Same
 * rules the normal update path uses (caption growth, media, URL, author,
 * posted time, stats, structured metadata).
 */
function hasMaterialGain(existing: CapturedPost, incoming: PostDraft): boolean {
  const gainedText =
    incoming.text.length > existing.text.length &&
    (existing.text.length === 0 || incoming.text.length > existing.text.length + 20);
  const gainedMedia = incoming.media.some((item) => !existing.media.some((old) => old.url === item.url));
  const gainedUrl =
    (!existing.url && !!incoming.url) ||
    (!existing.shareUrl && !!incoming.shareUrl) ||
    (isShareTrackingUrl(existing.url) && !!incoming.url && !isShareTrackingUrl(incoming.url)) ||
    (/^photo post$/i.test(existing.text.trim()) && !incoming.text.trim());
  // A signed Facebook link may still open today but stops working when its
  // token expires. Replacing it with the canonical form is a durable gain
  // even inside the short rewrite window.
  const gainedCanonicalFacebookUrl =
    existing.platform === "facebook" &&
    (
      [
        [existing.url, incoming.url],
        [existing.shareUrl, incoming.shareUrl ?? incoming.url],
      ] as const
    ).some(([oldUrl, newUrl]) => {
      if (!oldUrl || !newUrl) return false;
      const canonicalNew = canonicalFacebookUrl(newUrl);
      return canonicalNew !== null && canonicalNew !== oldUrl;
    });
  // A detail page (e.g. Zhihu's opened answer) can also fill metadata the
  // feed never showed: the author avatar, a posted time or counters. Those
  // are gap-filling improvements, not count churn, so let them through even
  // when the text is already complete.
  const mergedAuthor = mergeAuthor(existing.author, incoming.author);
  const existingPosted = cleanPosted(existing);
  const incomingPosted = cleanPosted(incoming);
  const gainedAuthor =
    (isPlaceholderAuthorName(existing.author.name) && !isPlaceholderAuthorName(mergedAuthor.name)) ||
    (!existing.author.avatar && !!mergedAuthor.avatar) ||
    (!existing.author.handle && !!mergedAuthor.handle) ||
    (!existing.author.url && !!mergedAuthor.url) ||
    (!existing.author.id && !!mergedAuthor.id) ||
    (!existing.author.verified && mergedAuthor.verified === true);
  const gainedPosted =
    (existingPosted.postedAt === null && incomingPosted.postedAt !== null) ||
    (!existingPosted.postedLabel && !!incomingPosted.postedLabel);
  const gainedStats =
    STAT_FIELDS.some(
      (field) => existing.stats?.[field] === undefined && incoming.stats?.[field] !== undefined,
    )
      // A card that starts rendering reaction icons (or more of them) is a
      // metadata gain even when every scalar counter already matched; without
      // this the breakdown would only land on first capture.
      || reactionTypesGained(existing.stats?.reactionTypes, incoming.stats?.reactionTypes);
  const gainedMetadata = metadataGained(existing, incoming);
  return (
    gainedText ||
    gainedMedia ||
    gainedUrl ||
    gainedCanonicalFacebookUrl ||
    gainedAuthor ||
    gainedPosted ||
    gainedStats ||
    gainedMetadata
  );
}

/**
 * Fold a same-batch derived Facebook draft into a canonical draft for the same
 * content (a dialog / opened post can be extracted alongside its feed card).
 * The merge keeps the canonical externalId/idQuality; if more than one
 * canonical draft matches, the derived draft is left untouched (ambiguous).
 */
function foldDerivedFacebookDrafts(byId: Map<string, PostDraft>): void {
  for (const [derivedId, derivedDraft] of Array.from(byId.entries())) {
    if (derivedDraft.platform !== "facebook" || derivedDraft.idQuality !== "derived") continue;
    const matches = Array.from(byId.entries()).filter(
      ([, draft]) =>
        draft.platform === "facebook" &&
        draft.idQuality === "canonical" &&
        sameFacebookContent(derivedDraft, draft),
    );
    if (matches.length !== 1) continue;
    const [canonicalId, canonicalDraft] = matches[0]!;
    // mergeDrafts(first, next) prefers `next`'s externalId and idQuality, so
    // putting the canonical draft second keeps the canonical identity.
    byId.set(canonicalId, mergeDrafts(derivedDraft, canonicalDraft));
    byId.delete(derivedId);
  }
}

/**
 * The same feed card can be re-enqueued after ONLY its content-derived id
 * changed: late-loaded media or a caption that grew after "See more" change
 * the derived hash. Fold a less-complete derived draft into the one it grew
 * into when that target is unique and both were captured close together.
 * `isFacebookDerivedGrowth` requires the same known author, old media still
 * present, and an exact caption-prefix/media-growth relation — see
 * `lib/reconcile.ts`.
 */
function foldGrownFacebookDrafts(byId: Map<string, PostDraft>): void {
  for (;;) {
    let folded = false;
    const entries = Array.from(byId.entries()).filter(
      ([, draft]) => draft.platform === "facebook" && draft.idQuality === "derived",
    );
    for (const [olderId, older] of entries) {
      if (!byId.has(olderId)) continue;
      const newer = entries.filter(
        ([otherId, other]) =>
          otherId !== olderId &&
          byId.has(otherId) &&
          Math.abs(other.capturedAt - older.capturedAt) <= DERIVED_GROWTH_WINDOW_MS &&
          isFacebookDerivedGrowth(older, other),
      );
      // Ambiguous growth targets are left untouched.
      if (newer.length !== 1) continue;
      const [newerId, newerDraft] = newer[0]!;
      // mergeDrafts(first, next) prefers `next`'s externalId, so putting the
      // fuller/newer draft second keeps the id matching its content hash.
      byId.set(newerId, mergeDrafts(older, newerDraft));
      byId.delete(olderId);
      folded = true;
      break;
    }
    if (!folded) break;
  }
}

async function upsertPostsInner(
  drafts: PostDraft[],
  now: number,
  options: { saved?: boolean } = {},
): Promise<UpsertResult> {
  // `openedFrom` is a one-shot navigation hint from the content script. Pull
  // it out before merging/storing so it never becomes post metadata.
  const navigationHints = new Map<string, string>();
  const safeDrafts = drafts
    .slice(0, 200)
    .map(normalizeDraft)
    .filter((draft): draft is PostDraft => draft !== null)
    .map((draft) => {
      if (!draft.openedFrom) return draft;
      if (draft.platform === "facebook" && draft.idQuality === "canonical") {
        navigationHints.set(makePostId(draft.platform, draft.externalId), draft.openedFrom);
      }
      const { openedFrom: _openedFrom, ...clean } = draft;
      return clean;
    });
  if (safeDrafts.length === 0) return { created: 0, updated: 0, skipped: 0 };

  // The same post can appear twice in one batch (e.g. a carousel updating in
  // place). Fold those drafts before the read so neither version is lost.
  // Drafts that reuse an externalId but belong to different authors are NOT
  // folded: the later author's draft is moved to a deterministic alias id.
  const byId = new Map<string, PostDraft>();
  for (const draft of safeDrafts) {
    const id = makePostId(draft.platform, draft.externalId);
    const existing = byId.get(id);
    if (existing && authorsConflict(existing.author, draft.author, draft.platform)) {
      if (sameCanonicalYoutube(existing, draft)) {
        byId.set(
          id,
          mergeDrafts(existing, {
            ...draft,
            author: reconcileYoutubeAuthor(existing.author, draft.author),
          }),
        );
        continue;
      }
      const aliasExternalId = conflictAliasExternalId(draft.platform, draft.externalId, draft.author);
      const aliasId = makePostId(draft.platform, aliasExternalId);
      const aliasDraft: PostDraft = { ...draft, externalId: aliasExternalId };
      const aliasExisting = byId.get(aliasId);
      byId.set(aliasId, aliasExisting ? mergeDrafts(aliasExisting, aliasDraft) : aliasDraft);
      continue;
    }
    byId.set(id, existing ? mergeDrafts(existing, draft) : draft);
  }

  // A batch can carry both the feed card (content-derived id) and the opened
  // post (canonical permalink). Fold the derived draft into the canonical one
  // before the database lookup so only the canonical record is written.
  foldDerivedFacebookDrafts(byId);
  // The same card re-captured under a new derived id (late media / grown
  // caption) is folded into the fuller derived draft for the same reason.
  foldGrownFacebookDrafts(byId);

  const db = await getDatabase();
  const keyed = Array.from(byId.entries()).map(([id, draft]) => ({ id, draft }));
  // Read both the canonical ids and the deterministic conflict-alias ids up
  // front, so a repeated capture of the conflicting author finds its record.
  const ids = new Set<string>();
  for (const { id, draft } of keyed) {
    ids.add(id);
    ids.add(aliasPostId(draft.platform, draft.externalId, draft.author));
  }

  const readTx = db.transaction(STORE_POSTS, "readonly");
  const readDone = transactionDone(readTx);
  const store = readTx.objectStore(STORE_POSTS);
  // Facebook records can live under either id shape (derived content id or
  // canonical permalink id), so a Facebook draft in the batch needs all posts
  // as reconciliation candidates. The request is wrapped immediately so its
  // result cannot be missed if it settles before the id lookups do.
  const needsFacebookLookup = keyed.some(
    ({ draft }) => draft.platform === "facebook" && (draft.idQuality === "canonical" || draft.idQuality === "derived"),
  );
  const allPostsPromise = needsFacebookLookup
    ? requestToPromise<CapturedPost[]>(store.getAll())
    : Promise.resolve<CapturedPost[]>([]);
  const existingRows = await Promise.all(
    Array.from(ids).map((id) => requestToPromise<CapturedPost | undefined>(store.get(id))),
  );
  const allPosts = await allPostsPromise;
  await readDone;

  const existingById = new Map<string, CapturedPost>();
  existingRows.forEach((row) => {
    if (row) existingById.set(row.id, row);
  });
  const fbRows = allPosts
    .filter((row) => row.platform === "facebook" && (row.idQuality === "canonical" || row.idQuality === "derived"))
    .map(normalizeReadRow);

  // Records whose derived row was folded into a canonical record during this
  // batch. A later draft for the same (now deleted) derived id must not bring
  // the duplicate back.
  const removedIds = new Set<string>();
  const absorbedIds = new Set<string>();
  const absorbedInto = new Map<string, string>();
  const fbCanonicalRows = fbRows.filter((row) => row.idQuality === "canonical");
  const fbDerivedRows = fbRows.filter((row) => row.idQuality === "derived");

  const saveRequested = options.saved === true;
  const toWrite: CapturedPost[] = [];
  const markSaved = (record: CapturedPost): CapturedPost =>
    saveRequested && !record.saved ? { ...record, saved: true } : record;
  /**
   * A fresh repeat sighting normally writes nothing. An explicit "save this
   * page" still has to flip `saved` on the record it matched instead of being
   * swallowed by the rewrite window.
   */
  const markSkippedSaved = (record: CapturedPost): boolean => {
    if (!saveRequested || record.saved) return false;
    toWrite.push({ ...record, saved: true });
    return true;
  };
  let created = 0;
  let updated = 0;
  let skipped = 0;

  const resolveAbsorbedId = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (absorbedInto.has(current) && !seen.has(current)) {
      seen.add(current);
      current = absorbedInto.get(current)!;
    }
    return current;
  };
  /**
   * A derived draft from an earlier iteration of this same batch may already
   * be sitting in `toWrite` (e.g. the feed card grew and absorbed the id the
   * navigation hint points at). Resolve that pending record too, so the
   * canonical draft can absorb it before anything is persisted.
   */
  const pendingDerived = (id: string): CapturedPost | undefined => {
    const current = resolveAbsorbedId(id);
    return toWrite.find(
      (row) =>
        row.id === current &&
        row.platform === "facebook" &&
        row.idQuality === "derived",
    );
  };

  for (const { id, draft } of keyed) {
    if (removedIds.has(id)) {
      skipped += 1;
      continue;
    }
    let targetId = id;
    let targetDraft = draft;
    let existing = existingById.get(id);
    // Identity collision: keep the earlier record canonical and store the
    // conflicting incoming post as its own record instead of blending.
    if (existing && sameCanonicalYoutube(existing, draft)) {
      targetDraft = {
        ...targetDraft,
        author: reconcileYoutubeAuthor(existing.author, draft.author),
      };
    } else if (existing && authorsConflict(existing.author, draft.author, draft.platform)) {
      const aliasExternalId = conflictAliasExternalId(draft.platform, draft.externalId, draft.author);
      targetId = makePostId(draft.platform, aliasExternalId);
      targetDraft = { ...draft, externalId: aliasExternalId };
      existing = existingById.get(targetId);
    }
    const reconcile = draft.platform === "facebook" && targetId === id;

    if (reconcile && targetDraft.idQuality === "canonical") {
      // The permalink is now known: fold every existing content-derived row for
      // this post into the canonical record.
      const duplicateRows = new Map<string, CapturedPost>();
      for (const row of fbDerivedRows) {
        if (
          row.id !== id &&
          !absorbedIds.has(row.id) &&
          !removedIds.has(row.id) &&
          sameFacebookContent(row, targetDraft)
        ) {
          duplicateRows.set(row.id, row);
        }
      }
      // A reader clicked this post inside a derived feed card. The detail view
      // may legitimately rewrite its caption/media (a reel lands with a poster
      // and different caption text), so that specific card is not required to
      // pass the content fingerprint. Still require the same known author and
      // a recent sighting to make a stale hint harmless.
      const openedFrom = navigationHints.get(id);
      if (openedFrom) {
        const hintedId = makePostId("facebook", openedFrom);
        const hinted =
          fbDerivedRows.find(
            (row) =>
              row.id === resolveAbsorbedId(hintedId) &&
              !absorbedIds.has(row.id) &&
              !removedIds.has(row.id) &&
              sameFacebookAuthor(row.author, targetDraft.author) &&
              now - Math.max(row.lastSeenAt ?? 0, row.capturedAt ?? 0) <=
                DERIVED_GROWTH_WINDOW_MS,
          ) ?? pendingDerived(hintedId);
        if (
          hinted &&
          sameFacebookAuthor(hinted.author, targetDraft.author) &&
          now - Math.max(hinted.lastSeenAt ?? 0, hinted.capturedAt ?? 0) <=
            DERIVED_GROWTH_WINDOW_MS
        ) {
          duplicateRows.set(hinted.id, hinted);
        }
      }
      const duplicates = Array.from(duplicateRows.values()).filter(
        (row) => !absorbedIds.has(row.id) && !removedIds.has(row.id),
      );
      if (duplicates.length > 0) {
        let record = existing ? mergePost(existing, targetDraft, now) : newPostRecord(id, targetDraft, now);
        for (const duplicate of duplicates) {
          const pending = toWrite.findIndex((row) => row.id === duplicate.id);
          if (pending >= 0) toWrite.splice(pending, 1);
          record = absorbDerivedPost(record, duplicate, now);
          absorbedIds.add(duplicate.id);
          removedIds.add(duplicate.id);
          absorbedInto.set(duplicate.id, id);
        }
        updated += 1;
        toWrite.push(markSaved(record));
        continue;
      }
    }

    if (reconcile && targetDraft.idQuality === "derived") {
      // A feed card can be seen again after the post was already opened under
      // its canonical permalink: treat it as a sighting of that record instead
      // of creating the derived twin back.
      const pendingCanonicals = toWrite.filter(
        (row) =>
          row.platform === "facebook" &&
          row.idQuality === "canonical" &&
          !removedIds.has(row.id),
      );
      const canonicalMatches = [...fbCanonicalRows, ...pendingCanonicals].filter(
        (row, index, all) =>
          row.id !== id &&
          !removedIds.has(row.id) &&
          all.findIndex((other) => other.id === row.id) === index &&
          sameFacebookContent(row, targetDraft),
      );
      if (canonicalMatches.length === 1) {
        const canonical = canonicalMatches[0]!;
        let record = mergePost(canonical, targetDraft, now);
        let absorbed = false;
        if (existing && existing.id !== canonical.id) {
          // Repair an archive that already holds both twins: keep the derived
          // row's user state, history and metadata in the canonical record.
          record = absorbDerivedPost(record, existing, now);
          absorbedIds.add(existing.id);
          removedIds.add(existing.id);
          absorbedInto.set(existing.id, canonical.id);
          absorbed = true;
        }
        if (
          !absorbed &&
          now - canonical.lastSeenAt < REWRITE_WINDOW_MS &&
          !hasMaterialGain(canonical, targetDraft)
        ) {
          if (markSkippedSaved(canonical)) updated += 1;
          else skipped += 1;
          continue;
        }
        updated += 1;
        toWrite.push(markSaved(record));
        continue;
      }
      if (canonicalMatches.length === 0) {
        // No canonical record for this content. A derived id can still change
        // for the same feed card: `derivedExternalId` hashes author + caption +
        // the first media pathnames, and the engine re-enqueues a card when
        // late-loaded media or a growing caption changes its signature. Fold
        // only a strict, growth-shaped less-complete snapshot seen recently.
        const recentEnough = (row: CapturedPost) =>
          now - Math.max(row.lastSeenAt ?? 0, row.capturedAt ?? 0) <= DERIVED_GROWTH_WINDOW_MS;
        const grown = fbDerivedRows.filter(
          (row) =>
            row.id !== id &&
            !absorbedIds.has(row.id) &&
            !removedIds.has(row.id) &&
            recentEnough(row) &&
            isFacebookDerivedGrowth(row, targetDraft),
        );
        if (grown.length > 0) {
          let record = existing
            ? mergePost(existing, targetDraft, now)
            : newPostRecord(id, targetDraft, now);
          for (const old of grown) {
            record = absorbDerivedPost(record, old, now);
            absorbedIds.add(old.id);
            removedIds.add(old.id);
            absorbedInto.set(old.id, id);
          }
          updated += 1;
          toWrite.push(markSaved(record));
          continue;
        }
        // Reversed order: this draft is an older, less-complete snapshot of a
        // derived record already stored under its newer id. Treat it as a
        // sighting of that record instead of creating a twin.
        const fresher = fbDerivedRows.filter(
          (row) =>
            row.id !== id &&
            !absorbedIds.has(row.id) &&
            !removedIds.has(row.id) &&
            isFacebookDerivedGrowth(targetDraft, row),
        );
        if (fresher.length > 1) {
          // Several fuller records qualify: do not guess and do not add a third.
          skipped += 1;
          continue;
        }
        if (fresher.length === 1) {
          const survivor = fresher[0]!;
          let record = mergePost(survivor, targetDraft, now);
          if (existing && existing.id !== survivor.id) {
            // Repair an archive that already holds both derived twins.
            record = absorbDerivedPost(record, existing, now);
            absorbedIds.add(existing.id);
            removedIds.add(existing.id);
            absorbedInto.set(existing.id, survivor.id);
            updated += 1;
            toWrite.push(markSaved(record));
            continue;
          }
          if (
            now - survivor.lastSeenAt < REWRITE_WINDOW_MS &&
            !hasMaterialGain(survivor, targetDraft)
          ) {
            if (markSkippedSaved(survivor)) updated += 1;
            else skipped += 1;
            continue;
          }
          updated += 1;
          toWrite.push(markSaved(record));
          continue;
        }
      }
    }

    if (!existing) {
      created += 1;
      toWrite.push(markSaved(newPostRecord(targetId, targetDraft, now)));
      continue;
    }

    const withinRewriteWindow = now - existing.lastSeenAt < REWRITE_WINDOW_MS;
    if (withinRewriteWindow && !hasMaterialGain(existing, targetDraft)) {
      if (markSkippedSaved(existing)) updated += 1;
      else skipped += 1;
      continue;
    }

    updated += 1;
    toWrite.push(markSaved(mergePost(existing, targetDraft, now)));
  }

  if (toWrite.length > 0 || removedIds.size > 0) {
    const stores: string[] = absorbedInto.size > 0 ? [STORE_POSTS, STORE_COLLECTIONS] : [STORE_POSTS];
    const writeTx = db.transaction(stores, "readwrite");
    const writeDone = transactionDone(writeTx);
    const writeStore = writeTx.objectStore(STORE_POSTS);
    for (const post of toWrite) writeStore.put(post);
    for (const removed of removedIds) writeStore.delete(removed);
    if (absorbedInto.size > 0) {
      const collectionStore = writeTx.objectStore(STORE_COLLECTIONS);
      // Issue the read before awaiting anything so it shares this transaction.
      const collections = await requestToPromise<Collection[]>(collectionStore.getAll());
      for (const collection of collections) {
        let changed = false;
        const postIds: string[] = [];
        for (const postId of collection.postIds) {
          const mapped = resolveAbsorbedId(postId);
          if (mapped !== postId) changed = true;
          if (!postIds.includes(mapped)) postIds.push(mapped);
        }
        if (!changed) continue;
        collectionStore.put({ ...collection, postIds, updatedAt: now });
      }
    }
    await writeDone;
    notifyChange();
  }

  return { created, updated, skipped };
}

/**
 * Loaded rows can be missing fields the UI dereferences (adSignals, tags,
 * quoted, stats). Reads run through the same normalizer that writes use; a
 * row the normalizer rejects is passed through untouched so one odd record
 * cannot make the whole archive disappear.
 */
function normalizeReadRow(row: CapturedPost): CapturedPost {
  return repairYoutubePosters(normalizeStoredPost(row) ?? row);
}

export async function getPost(id: string): Promise<CapturedPost | undefined> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const result = await requestToPromise<CapturedPost | undefined>(tx.objectStore(STORE_POSTS).get(id));
  await done;
  return result ? normalizeReadRow(result) : undefined;
}

export async function getAllPosts(): Promise<CapturedPost[]> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const rows = await requestToPromise<CapturedPost[]>(tx.objectStore(STORE_POSTS).getAll());
  await done;
  return rows.map(normalizeReadRow);
}

/*
 * `post.saved` and membership in the reserved default collection are two
 * views of the same set. The helpers below keep them in step inside a
 * caller-owned readwrite transaction that spans both stores. They are
 * deliberately best-effort with respect to missing posts/collections: a
 * save-state write should still succeed if the other side is not present yet.
 */

async function setSavedFlags(
  store: IDBObjectStore,
  postIds: Iterable<string>,
  saved: boolean,
): Promise<void> {
  for (const id of new Set(postIds)) {
    const post = await requestToPromise<CapturedPost | undefined>(store.get(id));
    if (!post || post.saved === saved) continue;
    store.put({ ...post, saved });
  }
}

async function addPostIdsToDefaultCollection(store: IDBObjectStore, postIds: Iterable<string>): Promise<void> {
  const collection = await requestToPromise<Collection | undefined>(store.get(DEFAULT_COLLECTION_ID));
  if (!collection) return;
  const current = new Set(collection.postIds);
  const added = Array.from(new Set(postIds)).filter((id) => !current.has(id));
  if (added.length === 0) return;
  store.put({
    ...collection,
    postIds: [...collection.postIds, ...added],
    updatedAt: Date.now(),
  });
}

async function removePostIdsFromDefaultCollection(store: IDBObjectStore, postIds: Iterable<string>): Promise<void> {
  const collection = await requestToPromise<Collection | undefined>(store.get(DEFAULT_COLLECTION_ID));
  if (!collection) return;
  const remove = new Set(postIds);
  const kept = collection.postIds.filter((id) => !remove.has(id));
  if (kept.length === collection.postIds.length) return;
  store.put({ ...collection, postIds: kept, updatedAt: Date.now() });
}

async function pruneCollectionsForDeletedPosts(store: IDBObjectStore, postIds: Set<string>): Promise<void> {
  const collections = await requestToPromise<Collection[]>(store.getAll());
  for (const collection of collections) {
    const kept = collection.postIds.filter((id) => !postIds.has(id));
    if (kept.length === collection.postIds.length) continue;
    store.put({ ...collection, postIds: kept, updatedAt: Date.now() });
  }
}

/**
 * Make an existing default collection and the posts' saved flags agree again:
 * saved posts are added to it and its members are marked saved. It never
 * creates the collection, because imports must not invent collections.
 */
async function reconcileDefaultCollectionStores(
  collectionStore: IDBObjectStore,
  postStore: IDBObjectStore,
): Promise<number> {
  const collection = await requestToPromise<Collection | undefined>(
    collectionStore.get(DEFAULT_COLLECTION_ID),
  );
  if (!collection) return 0;
  const posts = await requestToPromise<CapturedPost[]>(postStore.getAll());
  const members = new Set(collection.postIds);
  const nextPostIds = [...collection.postIds];
  let changed = 0;
  for (const post of posts) {
    if (post.saved) {
      if (members.has(post.id)) continue;
      members.add(post.id);
      nextPostIds.push(post.id);
      changed += 1;
    } else if (members.has(post.id)) {
      postStore.put({ ...post, saved: true });
      changed += 1;
    }
  }
  if (nextPostIds.length !== collection.postIds.length) {
    collectionStore.put({ ...collection, postIds: nextPostIds, updatedAt: Date.now() });
  }
  return changed;
}

/**
 * Run the saved/default-collection reconciliation as its own mutation. Used
 * after paths that bypass updatePost (for example undo-after-delete) and by
 * callers that import sidecars without going through importCollections.
 */
export function reconcileDefaultCollection(): Promise<boolean> {
  return serialize(async () => {
    const db = await getDatabase();
    const tx = db.transaction([STORE_COLLECTIONS, STORE_POSTS], "readwrite");
    const done = transactionDone(tx);
    const changed = await reconcileDefaultCollectionStores(
      tx.objectStore(STORE_COLLECTIONS),
      tx.objectStore(STORE_POSTS),
    );
    await done;
    if (changed > 0) notifyChange();
    return changed > 0;
  });
}

export function updatePost(id: string, patch: Partial<CapturedPost>): Promise<CapturedPost | undefined> {
  return serialize(() => updatePostInner(id, patch));
}

async function updatePostInner(id: string, patch: Partial<CapturedPost>): Promise<CapturedPost | undefined> {
  const db = await getDatabase();
  const syncSaved = patch.saved !== undefined;
  const tx = db.transaction(
    syncSaved ? [STORE_POSTS, STORE_COLLECTIONS] : STORE_POSTS,
    "readwrite",
  );
  const done = transactionDone(tx);
  const store = tx.objectStore(STORE_POSTS);
  const existing = await requestToPromise<CapturedPost | undefined>(store.get(id));
  if (!existing) {
    await done;
    return undefined;
  }

  const next: CapturedPost = { ...existing, ...patch, id: existing.id };
  next.text = next.text.slice(0, MAX_TEXT_LENGTH);
  if (next.sourceText) next.sourceText = next.sourceText.slice(0, MAX_TEXT_LENGTH);
  next.tags = normalizeTagList(patch.tags ?? existing.tags);
  next.saved = Boolean(next.saved);
  store.put(next);
  if (syncSaved) {
    const collections = tx.objectStore(STORE_COLLECTIONS);
    if (next.saved) await addPostIdsToDefaultCollection(collections, [id]);
    else await removePostIdsFromDefaultCollection(collections, [id]);
  }
  await done;
  notifyChange();
  return next;
}

/**
 * The edits a selection-mode bulk action can apply to many posts at once.
 * `addTags` and `removeTags` are applied before the list is clipped to the
 * per-post tag limit, and `saved` leaves the existing flag alone when omitted.
 */
export interface BulkPostPatch {
  saved?: boolean;
  addTags?: string[];
  removeTags?: string[];
}

/**
 * Apply save state and/or tag edits to many posts in one transaction. Missing
 * ids are skipped so a stale selection never fails the whole batch.
 */
export function updatePosts(ids: string[], patch: BulkPostPatch): Promise<CapturedPost[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return serialize(() => updatePostsInner(ids, patch));
}

async function updatePostsInner(ids: string[], patch: BulkPostPatch): Promise<CapturedPost[]> {
  const db = await getDatabase();
  const syncSaved = patch.saved !== undefined;
  const tx = db.transaction(
    syncSaved ? [STORE_POSTS, STORE_COLLECTIONS] : STORE_POSTS,
    "readwrite",
  );
  const done = transactionDone(tx);
  const store = tx.objectStore(STORE_POSTS);
  const add = patch.addTags ?? [];
  const remove = new Set(patch.removeTags ?? []);
  const updated: CapturedPost[] = [];
  for (const id of new Set(ids)) {
    const existing = await requestToPromise<CapturedPost | undefined>(store.get(id));
    if (!existing) continue;
    const next: CapturedPost = { ...existing };
    if (patch.saved !== undefined) next.saved = Boolean(patch.saved);
    if (add.length > 0 || remove.size > 0) {
      const kept = (existing.tags ?? []).filter((tag) => !remove.has(tag));
      next.tags = normalizeTagList([...kept, ...add]);
    }
    store.put(next);
    updated.push(next);
  }
  if (syncSaved && updated.length > 0) {
    const collections = tx.objectStore(STORE_COLLECTIONS);
    if (patch.saved) await addPostIdsToDefaultCollection(collections, updated.map((post) => post.id));
    else await removePostIdsFromDefaultCollection(collections, updated.map((post) => post.id));
  }
  await done;
  if (updated.length > 0) notifyChange();
  return updated;
}

export function deletePost(id: string): Promise<void> {
  return serialize(() => deletePostInner(id));
}

async function deletePostInner(id: string): Promise<void> {
  const db = await getDatabase();
  const tx = db.transaction([STORE_POSTS, STORE_COLLECTIONS], "readwrite");
  const done = transactionDone(tx);
  tx.objectStore(STORE_POSTS).delete(id);
  await pruneCollectionsForDeletedPosts(tx.objectStore(STORE_COLLECTIONS), new Set([id]));
  await done;
  notifyChange();
}

/**
 * Delete many posts in one transaction. Used by the library's selection mode
 * and by retention sweeps.
 */
export function deletePosts(ids: string[]): Promise<void> {
  if (ids.length === 0) return Promise.resolve();
  return serialize(() => deletePostsInner(ids));
}

async function deletePostsInner(ids: string[]): Promise<void> {
  const db = await getDatabase();
  const tx = db.transaction([STORE_POSTS, STORE_COLLECTIONS], "readwrite");
  const done = transactionDone(tx);
  const postsStore = tx.objectStore(STORE_POSTS);
  const doomed = new Set(ids);
  for (const id of doomed) postsStore.delete(id);
  await pruneCollectionsForDeletedPosts(tx.objectStore(STORE_COLLECTIONS), doomed);
  await done;
  notifyChange();
}

export async function countPosts(): Promise<number> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const count = await requestToPromise<number>(tx.objectStore(STORE_POSTS).count());
  await done;
  return count;
}

export interface PostViewDelta {
  id: string;
  /** Milliseconds of measured foreground reading time since the last flush. */
  ms: number;
  /** 1 when this is the first flush of a fresh page session for this post. */
  views?: number;
  /**
   * Latest dwell-qualified observation time carried by this flush. Advances
   * `lastSeenAt` even when the content-merging path skips the draft, and
   * starts a new encounter once the absent gap has reached the threshold.
   */
  seenAt?: number;
}

const MAX_VIEW_DELTA_MS = 10 * 60_000;

/**
 * Reading time is written separately from capture: a post can be captured
 * instantly but read for two minutes, and the content script flushes in
 * increments while the user scrolls.
 */
export function addPostViews(deltas: PostViewDelta[], now = Date.now()): Promise<number> {
  return serialize(() => addPostViewsInner(deltas, now));
}

async function addPostViewsInner(deltas: PostViewDelta[], now: number): Promise<number> {
  const clean = deltas
    .filter((delta) => typeof delta?.id === "string" && delta.id.includes(":"))
    .map((delta) => ({
      id: delta.id,
      ms: Math.min(Math.max(Math.round(delta.ms) || 0, 0), MAX_VIEW_DELTA_MS),
      views: Math.max(0, Math.floor(delta.views ?? 0)),
      seenAt:
        typeof delta.seenAt === "number" && Number.isFinite(delta.seenAt) && delta.seenAt > 0
          ? Math.min(Math.round(delta.seenAt), now)
          : 0,
    }))
    .filter((delta) => delta.ms > 0 || delta.views > 0 || delta.seenAt > 0)
    .slice(0, 200);
  if (clean.length === 0) return 0;

  const db = await getDatabase();
  const readTx = db.transaction(STORE_POSTS, "readonly");
  const readDone = transactionDone(readTx);
  const readStore = readTx.objectStore(STORE_POSTS);
  const existingRows = await Promise.all(
    clean.map((delta) => requestToPromise<CapturedPost | undefined>(readStore.get(delta.id))),
  );
  await readDone;

  const writeTx = db.transaction(STORE_POSTS, "readwrite");
  const writeDone = transactionDone(writeTx);
  const writeStore = writeTx.objectStore(STORE_POSTS);
  let written = 0;
  clean.forEach((delta, index) => {
    const existing = existingRows[index];
    if (!existing) return;
    written += 1;
    const next: CapturedPost = {
      ...existing,
      viewMs: (existing.viewMs ?? 0) + delta.ms,
      views: (existing.views ?? 0) + delta.views,
      lastViewedAt: now,
    };
    if (delta.seenAt > existing.lastSeenAt) {
      if (startsAnotherEncounter(existing.lastSeenAt, delta.seenAt)) {
        next.sightings = (existing.sightings ?? 1) + 1;
      }
      next.lastSeenAt = delta.seenAt;
    }
    writeStore.put(next);
  });
  await writeDone;
  if (written > 0) notifyChange();
  return written;
}

export interface ProfileVisitInput {
  draft: ProfileDraft;
  /** Foreground milliseconds since the previous flush for this session. */
  ms: number;
  /** True on the first flush of a freshly loaded profile page. */
  newVisit?: boolean;
}

/**
 * Record (or refresh) an author page the user actually opened. One row per
 * platform+handle; visits accumulate across days so "the photographer I spent
 * four minutes on" survives a single accidental reload.
 */
export function recordProfileVisit(input: ProfileVisitInput, now = Date.now()): Promise<CapturedProfile | undefined> {
  return serialize(() => recordProfileVisitInner(input, now));
}

async function recordProfileVisitInner(
  input: ProfileVisitInput,
  now: number,
): Promise<CapturedProfile | undefined> {
  const draft = normalizeProfileDraft(input.draft);
  if (!draft) return undefined;
  const id = makeProfileId(draft.platform, draft.handle);
  const ms = Math.min(Math.max(Math.round(input.ms) || 0, 0), MAX_VIEW_DELTA_MS);

  const db = await getDatabase();
  const readTx = db.transaction(STORE_PROFILES, "readonly");
  const readDone = transactionDone(readTx);
  const existing = await requestToPromise<CapturedProfile | undefined>(
    readTx.objectStore(STORE_PROFILES).get(id),
  );
  await readDone;

  let next: CapturedProfile;
  if (!existing) {
    next = {
      ...draft,
      id,
      viewMs: ms,
      visits: 1,
      firstSeenAt: draft.capturedAt || now,
      lastSeenAt: now,
      lastViewMs: ms,
      saved: false,
      tags: [],
      version: 1,
    };
  } else {
    next = {
      ...existing,
      name: draft.name || existing.name,
      url: draft.url || existing.url,
      avatar: draft.avatar || existing.avatar,
      bio: draft.bio || existing.bio,
      followersLabel: draft.followersLabel || existing.followersLabel,
      followers: draft.followers ?? existing.followers,
      context: { ...existing.context, ...draft.context },
      viewMs: existing.viewMs + ms,
      visits: existing.visits + (input.newVisit ? 1 : 0),
      lastSeenAt: now,
      lastViewMs: input.newVisit ? ms : existing.lastViewMs + ms,
    };
  }

  const writeTx = db.transaction(STORE_PROFILES, "readwrite");
  const writeDone = transactionDone(writeTx);
  writeTx.objectStore(STORE_PROFILES).put(next);
  await writeDone;
  notifyChange();
  return next;
}

export async function getAllProfiles(): Promise<CapturedProfile[]> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_PROFILES, "readonly");
  const done = transactionDone(tx);
  const rows = await requestToPromise<CapturedProfile[]>(tx.objectStore(STORE_PROFILES).getAll());
  await done;
  return rows.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

export async function getProfile(id: string): Promise<CapturedProfile | undefined> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_PROFILES, "readonly");
  const done = transactionDone(tx);
  const row = await requestToPromise<CapturedProfile | undefined>(tx.objectStore(STORE_PROFILES).get(id));
  await done;
  return row;
}

export function updateProfile(id: string, patch: Partial<CapturedProfile>): Promise<CapturedProfile | undefined> {
  return serialize(async () => {
    const db = await getDatabase();
    const readTx = db.transaction(STORE_PROFILES, "readonly");
    const readDone = transactionDone(readTx);
    const existing = await requestToPromise<CapturedProfile | undefined>(
      readTx.objectStore(STORE_PROFILES).get(id),
    );
    await readDone;
    if (!existing) return undefined;
    const next: CapturedProfile = {
      ...existing,
      ...patch,
      id: existing.id,
      tags: patch.tags ? normalizeTagList(patch.tags) : existing.tags,
    };
    const writeTx = db.transaction(STORE_PROFILES, "readwrite");
    const writeDone = transactionDone(writeTx);
    writeTx.objectStore(STORE_PROFILES).put(next);
    await writeDone;
    notifyChange();
    return next;
  });
}

export function deleteProfile(id: string): Promise<void> {
  return serialize(async () => {
    const db = await getDatabase();
    const tx = db.transaction(STORE_PROFILES, "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(STORE_PROFILES).delete(id);
    await done;
    notifyChange();
  });
}

/**
 * The edits a People-selection action can apply to many profiles at once.
 * Saved and tags live on the profile record only; captured posts are never
 * changed by this operation.
 */
export interface BulkProfilePatch {
  saved?: boolean;
  addTags?: string[];
  removeTags?: string[];
}

/**
 * Apply saved state and/or tag edits to many profiles in one transaction.
 * Missing ids are skipped so a stale selection never fails the whole batch.
 */
export function updateProfiles(ids: string[], patch: BulkProfilePatch): Promise<CapturedProfile[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return serialize(async () => {
    const db = await getDatabase();
    const tx = db.transaction(STORE_PROFILES, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_PROFILES);
    const add = patch.addTags ?? [];
    const remove = new Set(patch.removeTags ?? []);
    const updated: CapturedProfile[] = [];
    for (const id of new Set(ids)) {
      const existing = await requestToPromise<CapturedProfile | undefined>(store.get(id));
      if (!existing) continue;
      const next: CapturedProfile = { ...existing };
      if (patch.saved !== undefined) next.saved = Boolean(patch.saved);
      if (add.length > 0 || remove.size > 0) {
        const kept = (existing.tags ?? []).filter((tag) => !remove.has(tag));
        next.tags = normalizeTagList([...kept, ...add]);
      }
      store.put(next);
      updated.push(next);
    }
    await done;
    if (updated.length > 0) notifyChange();
    return updated;
  });
}

/**
 * Delete many profiles in one transaction. Posts stay in the archive, so an
 * undo can restore the exact profile rows through importProfiles.
 */
export function deleteProfiles(ids: string[]): Promise<void> {
  if (ids.length === 0) return Promise.resolve();
  return serialize(async () => {
    const db = await getDatabase();
    const tx = db.transaction(STORE_PROFILES, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_PROFILES);
    for (const id of new Set(ids)) store.delete(id);
    await done;
    notifyChange();
  });
}

export async function countProfiles(): Promise<number> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_PROFILES, "readonly");
  const done = transactionDone(tx);
  const count = await requestToPromise<number>(tx.objectStore(STORE_PROFILES).count());
  await done;
  return count;
}

export async function countByPlatform(): Promise<Record<Platform, number>> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const index = tx.objectStore(STORE_POSTS).index("platform");
  const counts = await Promise.all(
    PLATFORM_LIST.map((platform) => requestToPromise<number>(index.count(IDBKeyRange.only(platform)))),
  );
  await done;
  return PLATFORM_LIST.reduce(
    (record, platform, index) => {
      record[platform] = counts[index] ?? 0;
      return record;
    },
    {} as Record<Platform, number>,
  );
}

/** Newest captures first, without loading the whole archive. */
export async function getRecentPosts(limit = 3): Promise<CapturedPost[]> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const index = tx.objectStore(STORE_POSTS).index("capturedAt");
  const rows: CapturedPost[] = [];
  await new Promise<void>((resolve, reject) => {
    const request = index.openCursor(null, "prev");
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || rows.length >= limit) {
        resolve();
        return;
      }
      rows.push(cursor.value as CapturedPost);
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
  await done;
  return rows.map(normalizeReadRow);
}

/**
 * The same day-seeded pick as `resurfacedPosts` in lib/resurface.ts, but
 * without loading every old post: only the capturedAt keys are read, the
 * handful of winners are then fetched by primary key.
 */
export async function getResurfacedPosts(now = Date.now(), count = 5): Promise<CapturedPost[]> {
  if (count <= 0) return [];
  const cutoff = now - RESURFACE_AFTER_DAYS * 86_400_000;
  const db = await getDatabase();

  const keyTx = db.transaction(STORE_POSTS, "readonly");
  const keyDone = transactionDone(keyTx);
  const keys = await requestToPromise<IDBValidKey[]>(
    keyTx.objectStore(STORE_POSTS).index("capturedAt").getAllKeys(IDBKeyRange.upperBound(cutoff, true)),
  );
  await keyDone;
  if (keys.length === 0) return [];

  const seed = dayKey(now);
  const winners = keys
    .map((key) => ({ key, score: fnv1a(`${String(key)}|${seed}`) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, count);

  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const store = tx.objectStore(STORE_POSTS);
  const rows = await Promise.all(
    winners.map(({ key }) => requestToPromise<CapturedPost | undefined>(store.get(key))),
  );
  await done;

  const posts: CapturedPost[] = [];
  for (const row of rows) if (row) posts.push(normalizeReadRow(row));
  return posts;
}

export async function countSinceForPlatform(platform: Platform, timestamp: number): Promise<number> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const index = tx.objectStore(STORE_POSTS).index("platformCapturedAt");
  const range = IDBKeyRange.bound([platform, timestamp], [platform, Number.MAX_SAFE_INTEGER], true, false);
  const count = await requestToPromise<number>(index.count(range));
  await done;
  return count;
}

export async function countSince(timestamp: number): Promise<number> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const index = tx.objectStore(STORE_POSTS).index("capturedAt");
  const count = await requestToPromise<number>(index.count(IDBKeyRange.lowerBound(timestamp, true)));
  await done;
  return count;
}

/** Daily counts for the last N local days, newest first. */
export async function dailyCounts(days = 7): Promise<DayCount[]> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_POSTS, "readonly");
  const done = transactionDone(tx);
  const index = tx.objectStore(STORE_POSTS).index("capturedAt");
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));

  const buckets = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    buckets.set(dayKey(date.getTime()), 0);
  }

  await new Promise<void>((resolve, reject) => {
    const request = index.openCursor(IDBKeyRange.lowerBound(start.getTime()));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve();
        return;
      }
      const post = cursor.value as CapturedPost;
      const key = dayKey(post.capturedAt);
      buckets.set(key, (buckets.get(key) ?? 0) + 1);
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
  await done;

  return Array.from(buckets.entries())
    .map(([day, count]) => ({ day, count }))
    .reverse();
}

function dayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Posts older than the retention window, excluding anything the user kept:
 * saved posts, tagged posts and posts filed in any collection. Collection
 * membership is user data just like a tag — retention must not make a
 * collection silently lose its oldest entries.
 */
export async function findExpired(cutoff: number): Promise<CapturedPost[]> {
  const db = await getDatabase();
  const tx = db.transaction([STORE_POSTS, STORE_COLLECTIONS], "readonly");
  const done = transactionDone(tx);
  const collections = await requestToPromise<Collection[]>(
    tx.objectStore(STORE_COLLECTIONS).getAll(),
  );
  const inCollection = new Set<string>();
  for (const collection of collections) {
    for (const id of collection.postIds ?? []) inCollection.add(id);
  }
  const index = tx.objectStore(STORE_POSTS).index("capturedAt");
  const expired: CapturedPost[] = [];
  await new Promise<void>((resolve, reject) => {
    const request = index.openCursor(IDBKeyRange.upperBound(cutoff, true));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve();
        return;
      }
      const post = cursor.value as CapturedPost;
      if (!post.saved && (post.tags ?? []).length === 0 && !inCollection.has(post.id)) {
        expired.push(post);
      }
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
  await done;
  return expired;
}

export async function metaGet<T>(key: string): Promise<T | undefined> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_META, "readonly");
  const done = transactionDone(tx);
  const row = await requestToPromise<{ key: string; value: T } | undefined>(tx.objectStore(STORE_META).get(key));
  await done;
  return row?.value;
}

export async function metaSet<T>(key: string, value: T): Promise<void> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_META, "readwrite");
  const done = transactionDone(tx);
  tx.objectStore(STORE_META).put({ key, value });
  await done;
}

/** Every `meta` row, sorted by key, for full-library exports. */
export async function getAllMeta(): Promise<MetaEntry[]> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_META, "readonly");
  const done = transactionDone(tx);
  const rows = await requestToPromise<MetaEntry[]>(tx.objectStore(STORE_META).getAll());
  await done;
  return rows
    .map((row) => ({ key: row.key, value: row.value }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export interface MetaImportResult {
  created: number;
  updated: number;
  skipped: number;
}

/**
 * Merge imported `meta` rows without losing local state.
 *
 * - numeric counters/timestamps (`maintenance:last`, `visit:*`): keep the max,
 * - string arrays (`aftersee:duplicates:ignored`): union, local order first,
 * - anything else: keep the local value (an imported archive must not
 *   overwrite newer local state this merge does not understand).
 *
 * On a cleared profile every row is a create, so a Clear → import restores the
 * archive exactly. Invalid rows are ignored.
 */
export function importMeta(entries: MetaEntry[]): Promise<MetaImportResult> {
  return serialize(async () => {
    const result: MetaImportResult = { created: 0, updated: 0, skipped: 0 };
    if (!Array.isArray(entries) || entries.length === 0) return result;
    const byKey = new Map<string, MetaEntry>();
    for (const raw of entries) {
      const entry = normalizeMetaEntry(raw);
      if (!entry) continue;
      byKey.set(entry.key, entry);
    }
    if (byKey.size === 0) return result;

    const db = await getDatabase();
    const tx = db.transaction(STORE_META, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_META);
    for (const entry of byKey.values()) {
      const existing = await requestToPromise<{ key: string; value: unknown } | undefined>(store.get(entry.key));
      if (!existing) {
        result.created += 1;
        store.put({ key: entry.key, value: entry.value });
        continue;
      }
      const merged = mergeMetaValue(existing.value, entry.value);
      if (merged.changed) {
        result.updated += 1;
        store.put({ key: entry.key, value: merged.value });
      } else {
        result.skipped += 1;
      }
    }
    await done;
    notifyChange();
    return result;
  });
}

function mergeMetaValue(existing: unknown, incoming: unknown): { value: unknown; changed: boolean } {
  if (
    typeof existing === "number" &&
    typeof incoming === "number" &&
    Number.isFinite(existing) &&
    Number.isFinite(incoming)
  ) {
    return incoming > existing ? { value: incoming, changed: true } : { value: existing, changed: false };
  }
  if (
    Array.isArray(existing) &&
    Array.isArray(incoming) &&
    existing.every((item) => typeof item === "string") &&
    incoming.every((item) => typeof item === "string")
  ) {
    const union: string[] = Array.from(new Set([...existing, ...incoming]));
    if (union.length === existing.length) return { value: existing, changed: false };
    return { value: union, changed: true };
  }
  return { value: existing, changed: false };
}

export function clearArchive(): Promise<void> {
  return serialize(async () => {
    const db = await getDatabase();
    const tx = db.transaction(
      [STORE_POSTS, STORE_PROFILES, STORE_META, STORE_COLLECTIONS, STORE_SEARCHES, STORE_MEDIA],
      "readwrite",
    );
    const done = transactionDone(tx);
    tx.objectStore(STORE_POSTS).clear();
    tx.objectStore(STORE_PROFILES).clear();
    tx.objectStore(STORE_META).clear();
    tx.objectStore(STORE_COLLECTIONS).clear();
    tx.objectStore(STORE_SEARCHES).clear();
    tx.objectStore(STORE_MEDIA).clear();
    await done;
    notifyChange();
  });
}

/* ------------------------------------------------------------------ */
/* Local media snapshots (v7)                                          */
/* ------------------------------------------------------------------ */

/**
 * Small locally-captured frames (currently video posters) are a fallback,
 * not a second archive. The budget is enforced by LRU eviction over the
 * `media` store; saved posts and posts in collections are never evicted.
 */
export const DEFAULT_MEDIA_BUDGET_MB = 512;
/** Hard cap for a single store write; snapshots are small JPEG frames. */
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

export interface MediaSnapshot {
  /** Content-addressed key, also stored on MediaRef.snapshot. */
  key: string;
  bytes: Blob;
  mime: string;
  createdAt: number;
  /** Touched on read; LRU eviction order uses this (oldest first). */
  lastOpenedAt: number;
  size: number;
}

export interface PutSnapshotInput {
  key: string;
  bytes: Blob;
  mime?: string;
  createdAt?: number;
}

export interface SnapshotOptions {
  /** Maximum total bytes; defaults to 512 MB. */
  budgetBytes?: number;
  now?: number;
}

export interface EvictResult {
  removed: number;
  freedBytes: number;
  remainingBytes: number;
  protectedSnapshots: number;
}

function snapshotBudget(options: SnapshotOptions): number {
  const value = options.budgetBytes;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  return DEFAULT_MEDIA_BUDGET_MB * 1024 * 1024;
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: string; code?: number };
  return (
    candidate.name === "QuotaExceededError" ||
    candidate.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

function snapshotKeysOfPost(post: CapturedPost): string[] {
  const keys: string[] = [];
  const collect = (media: MediaRef[] | undefined) => {
    for (const item of media ?? []) {
      if (typeof item?.snapshot === "string" && item.snapshot) keys.push(item.snapshot);
    }
  };
  collect(post.media);
  collect(post.quoted?.media);
  return keys;
}

async function readSnapshotState(
  db: IDBDatabase,
): Promise<{ rows: MediaSnapshot[]; protectedKeys: Set<string> }> {
  const tx = db.transaction([STORE_MEDIA, STORE_POSTS, STORE_COLLECTIONS], "readonly");
  const done = transactionDone(tx);
  const rows = await requestToPromise<MediaSnapshot[]>(tx.objectStore(STORE_MEDIA).getAll());
  const posts = await requestToPromise<CapturedPost[]>(tx.objectStore(STORE_POSTS).getAll());
  const collections = await requestToPromise<Collection[]>(tx.objectStore(STORE_COLLECTIONS).getAll());
  await done;

  const inCollection = new Set<string>();
  for (const collection of collections) {
    for (const id of collection.postIds ?? []) inCollection.add(id);
  }
  const protectedKeys = new Set<string>();
  for (const post of posts) {
    if (!post.saved && !inCollection.has(post.id)) continue;
    for (const key of snapshotKeysOfPost(post)) protectedKeys.add(key);
  }
  return { rows, protectedKeys };
}

async function writeSnapshotRecord(db: IDBDatabase, record: MediaSnapshot): Promise<void> {
  const tx = db.transaction(STORE_MEDIA, "readwrite");
  const done = transactionDone(tx);
  tx.objectStore(STORE_MEDIA).put(record);
  await done;
}

async function evictInner(options: SnapshotOptions = {}): Promise<EvictResult> {
  const db = await getDatabase();
  const budget = snapshotBudget(options);
  const { rows, protectedKeys } = await readSnapshotState(db);
  let total = 0;
  for (const row of rows) total += Math.max(0, row.size || row.bytes?.size || 0);
  const result: EvictResult = {
    removed: 0,
    freedBytes: 0,
    remainingBytes: total,
    protectedSnapshots: rows.filter((row) => protectedKeys.has(row.key)).length,
  };
  if (total <= budget) return result;

  // Oldest read first; ties broken by creation time and key for determinism.
  const candidates = rows
    .filter((row) => !protectedKeys.has(row.key))
    .sort(
      (a, b) =>
        a.lastOpenedAt - b.lastOpenedAt || a.createdAt - b.createdAt || a.key.localeCompare(b.key),
    );
  const doomed: MediaSnapshot[] = [];
  for (const row of candidates) {
    if (total <= budget) break;
    doomed.push(row);
    total -= Math.max(0, row.size || row.bytes?.size || 0);
  }
  if (doomed.length === 0) return result;

  const tx = db.transaction(STORE_MEDIA, "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore(STORE_MEDIA);
  for (const row of doomed) store.delete(row.key);
  await done;

  let freed = 0;
  for (const row of doomed) freed += Math.max(0, row.size || row.bytes?.size || 0);
  result.removed = doomed.length;
  result.freedBytes = freed;
  result.remainingBytes = total;
  return result;
}

/** Enforce the snapshot budget now (also used after settings changes). */
export function evict(options: SnapshotOptions = {}): Promise<EvictResult> {
  return serialize(() => evictInner(options));
}

/** Explicit alias for callers that prefer a descriptive name. */
export const evictSnapshots = evict;

/**
 * Store one content-addressed snapshot. Fail-open: invalid blobs, quota
 * errors and a failed retry all return null without disturbing capture.
 * On quota pressure the LRU sweep runs first, then the write is retried once.
 */
export function putSnapshot(
  input: PutSnapshotInput,
  options: SnapshotOptions = {},
): Promise<MediaSnapshot | null> {
  return serialize(async () => {
    try {
      const key = typeof input?.key === "string" ? input.key.trim() : "";
      const bytes = input?.bytes;
      if (!key || !bytes || typeof bytes.size !== "number" || bytes.size <= 0) return null;
      if (bytes.size > MAX_SNAPSHOT_BYTES) return null;
      if (typeof Blob !== "undefined" && !(bytes instanceof Blob)) return null;
      const now =
        typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
      const record: MediaSnapshot = {
        key,
        bytes,
        mime: input.mime || bytes.type || "application/octet-stream",
        createdAt:
          typeof input.createdAt === "number" && Number.isFinite(input.createdAt)
            ? input.createdAt
            : now,
        lastOpenedAt: now,
        size: bytes.size,
      };
      const db = await getDatabase();
      const budget = snapshotBudget(options);

      try {
        await writeSnapshotRecord(db, record);
      } catch (error) {
        if (!isQuotaError(error)) return null;
        try {
          // Leave room for the incoming record, then retry exactly once.
          await evictInner({ ...options, budgetBytes: Math.max(0, budget - record.size) });
          await writeSnapshotRecord(db, record);
        } catch {
          return null;
        }
        await evictInner(options).catch(() => undefined);
        return record;
      }

      await evictInner(options).catch(() => undefined);
      return record;
    } catch {
      return null;
    }
  });
}

/**
 * Read a snapshot and refresh its LRU timestamp. Returns undefined for
 * missing/corrupt records so callers can keep using the remote URL.
 */
export function getSnapshot(key: string): Promise<MediaSnapshot | undefined> {
  return serialize(async () => {
    try {
      if (typeof key !== "string" || !key) return undefined;
      const db = await getDatabase();
      const tx = db.transaction(STORE_MEDIA, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_MEDIA);
      const record = await requestToPromise<MediaSnapshot | undefined>(store.get(key));
      if (!record || !(record.bytes instanceof Blob)) {
        await done;
        return undefined;
      }
      const next: MediaSnapshot = { ...record, lastOpenedAt: Date.now() };
      store.put(next);
      await done;
      return next;
    } catch {
      return undefined;
    }
  });
}

/**
 * Attach a stored snapshot key to an existing post's media entry. Accepts
 * either `(postId, key, mediaIndex?)` or `(postId, mediaIndex, key)`.
 * Without an index the first media item lacking a snapshot is used.
 */
export function attachSnapshot(
  postId: string,
  keyOrIndex: string | number,
  indexOrKey?: string | number,
): Promise<CapturedPost | null> {
  let snapshotKey: string;
  let requestedIndex: number | undefined;
  if (typeof keyOrIndex === "number") {
    requestedIndex = keyOrIndex;
    snapshotKey = typeof indexOrKey === "string" ? indexOrKey : "";
  } else {
    snapshotKey = keyOrIndex;
    requestedIndex = typeof indexOrKey === "number" ? indexOrKey : undefined;
  }
  return serialize(async () => {
    if (!snapshotKey) return null;
    const db = await getDatabase();
    const tx = db.transaction(STORE_POSTS, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_POSTS);
    const post = await requestToPromise<CapturedPost | undefined>(store.get(postId));
    if (!post) {
      await done;
      return null;
    }
    const media = post.media ?? [];
    const index =
      typeof requestedIndex === "number" && requestedIndex >= 0 && requestedIndex < media.length
        ? requestedIndex
        : media.findIndex((item) => !item.snapshot);
    if (index < 0) {
      await done;
      return null;
    }
    const nextMedia = media.slice();
    nextMedia[index] = { ...nextMedia[index]!, snapshot: snapshotKey };
    const updated: CapturedPost = { ...post, media: nextMedia };
    store.put(updated);
    await done;
    notifyChange();
    return updated;
  });
}

export interface ImportPostsResult extends UpsertResult {
  /**
   * Size-cap cuts validate-on-import had to apply to the accepted posts.
   * Zeroes when every stored post is a faithful copy of the incoming record.
   */
  trimmed: ImportTrimReport;
}

export function importPosts(posts: CapturedPost[]): Promise<ImportPostsResult> {
  return serialize(() => importPostsInner(posts));
}

async function importPostsInner(posts: CapturedPost[]): Promise<ImportPostsResult> {
  const result: ImportPostsResult = {
    created: 0,
    updated: 0,
    skipped: 0,
    trimmed: emptyImportTrimReport(),
  };
  const valid: CapturedPost[] = [];
  for (const raw of posts.slice(0, MAX_IMPORT_POSTS)) {
    const normalized = normalizeStoredPostWithReport(raw);
    if (!normalized.post) continue;
    addImportTrim(result.trimmed, normalized.trimmed);
    valid.push(normalized.post);
  }
  if (valid.length === 0) return result;

  const db = await getDatabase();
  const readRows = async (ids: string[]): Promise<Map<string, CapturedPost>> => {
    const out = new Map<string, CapturedPost>();
    if (ids.length === 0) return out;
    const readTx = db.transaction(STORE_POSTS, "readonly");
    const readDone = transactionDone(readTx);
    const store = readTx.objectStore(STORE_POSTS);
    const rows = await Promise.all(ids.map((id) => requestToPromise<CapturedPost | undefined>(store.get(id))));
    await readDone;
    rows.forEach((row) => {
      if (row) out.set(row.id, row);
    });
    return out;
  };

  const existingById = await readRows(Array.from(new Set(valid.map((post) => post.id))));

  // Resolve each incoming post to the id it merges into. A conflicting author
  // never merges into the canonical record: it is written beside it under the
  // same deterministic alias id the capture path uses.
  const plannedById = new Map<string, CapturedPost>();
  const plan: Array<{ id: string; post: CapturedPost }> = [];
  for (const post of valid) {
    let target = post;
    let id = post.id;
    const current = existingById.get(id) ?? plannedById.get(id);
    if (current && sameCanonicalYoutube(current, target)) {
      target = { ...target, author: reconcileYoutubeAuthor(current.author, target.author) };
    } else if (current && authorsConflict(current.author, target.author, target.platform)) {
      const aliasExternalId = conflictAliasExternalId(target.platform, target.externalId, target.author);
      const aliasId = makePostId(target.platform, aliasExternalId);
      target = { ...target, id: aliasId, externalId: aliasExternalId };
      id = aliasId;
    }
    plan.push({ id, post: target });
    plannedById.set(id, target);
  }

  const aliasIds = Array.from(new Set(plan.map((item) => item.id))).filter((id) => !existingById.has(id));
  for (const [id, row] of await readRows(aliasIds)) existingById.set(id, row);

  const staged = new Map<string, CapturedPost>();
  for (const { id, post } of plan) {
    const existing = existingById.get(id) ?? staged.get(id);
    if (!existing) {
      result.created += 1;
      staged.set(id, {
        ...post,
        id,
        text: post.text.slice(0, MAX_TEXT_LENGTH),
        tags: normalizeTagList(post.tags),
        version: 1,
      });
      continue;
    }
    result.updated += 1;
    const author = mergeAuthor(existing.author, post.author);
    const existingPosted = cleanPosted(existing);
    const postPosted = cleanPosted(post);
    const mergedText = mergeCapturedText(existing, post);
    staged.set(id, {
      ...existing,
      ...post,
      id: existing.id,
      externalId: existing.externalId,
      idQuality: existing.idQuality === "canonical" || post.idQuality === "canonical" ? "canonical" : "derived",
      author,
      authorKey: normalizeAuthorKey(author),
      text: mergedText.text,
      url: usableExistingUrl(existing.url, existing.platform) ? existing.url : post.url ?? existing.url,
      shareUrl: existing.shareUrl ?? post.shareUrl ?? null,
      kind: post.kind !== "unknown" ? post.kind : existing.kind,
      context: mergeContext(existing.context, post.context),
      postedAt: existingPosted.postedAt ?? postPosted.postedAt ?? null,
      postedLabel: existingPosted.postedLabel ?? postPosted.postedLabel ?? null,
      stats: mergeStats(existing.stats, post.stats),
      quoted: preferQuoted(existing.quoted, post.quoted),
      replyToPost: preferQuoted(existing.replyToPost, post.replyToPost),
      outboundUrl: post.outboundUrl ?? existing.outboundUrl ?? null,
      lang: mergedText.lang,
      description:
        (post.description ?? "").length > (existing.description ?? "").length
          ? post.description
          : existing.description,
      durationSec: post.durationSec ?? existing.durationSec,
      edited: existing.edited === true || post.edited === true ? true : undefined,
      translatedFrom: mergedText.translatedFrom,
      sourceText: mergedText.sourceText,
      topics: mergeStringList(existing.topics, post.topics, 20),
      source: post.source ?? existing.source,
      audio: post.audio ?? existing.audio,
      coauthors: mergeStringList(existing.coauthors, post.coauthors, 5),
      audience: post.audience ?? existing.audience,
      location: post.location ?? existing.location,
      linkPreview: mergeLinkPreview(existing.linkPreview, post.linkPreview),
      subtype: post.subtype ?? existing.subtype,
      pollOptions: post.pollOptions?.length ? post.pollOptions : existing.pollOptions,
      articleTitle: post.articleTitle ?? existing.articleTitle,
      flair: post.flair ?? existing.flair,
      nsfw: existing.nsfw === true || post.nsfw === true ? true : undefined,
      spoiler: existing.spoiler === true || post.spoiler === true ? true : undefined,
      paywalled: existing.paywalled === true || post.paywalled === true ? true : undefined,
      saved: existing.saved || post.saved,
      tags: normalizeTagList([...existing.tags, ...post.tags]),
      media: mergeMedia(existing.media, post.media),
      lastSeenAt: Math.max(existing.lastSeenAt, post.lastSeenAt ?? 0),
      sightings: Math.max(existing.sightings, post.sightings ?? 1),
      viewMs: Math.max(existing.viewMs ?? 0, post.viewMs ?? 0),
      views: Math.max(existing.views ?? 0, post.views ?? 0),
      lastViewedAt: Math.max(existing.lastViewedAt ?? 0, post.lastViewedAt ?? 0),
      capturedAt: Math.min(existing.capturedAt, post.capturedAt ?? existing.capturedAt),
      isAd: existing.isAd || post.isAd === true,
      isForum: existing.isForum || post.isForum === true,
      hasMedia: existing.hasMedia || post.media.length > 0,
      adSignals: Array.from(new Set([...existing.adSignals, ...post.adSignals])).slice(0, 8),
      version: 1,
    });
  }

  if (staged.size > 0) {
    const tx = db.transaction(STORE_POSTS, "readwrite");
    const done = transactionDone(tx);
    const writeStore = tx.objectStore(STORE_POSTS);
    for (const post of staged.values()) writeStore.put(post);
    await done;
    notifyChange();
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Archive sidecars (profiles, collections, saved searches)            */
/* ------------------------------------------------------------------ */

/**
 * Merge imported profiles. A profile is "the page I looked at", so the
 * imported row contributes identity fields, while the local row keeps its
 * measured attention (`viewMs`, `visits`, `firstSeenAt`) — importing a backup
 * should not erase how much time this machine actually spent reading.
 */
export function importProfiles(profiles: CapturedProfile[]): Promise<UpsertResult> {
  return serialize(async () => {
    const result: UpsertResult = { created: 0, updated: 0, skipped: 0 };
    const valid = profiles
      .slice(0, MAX_IMPORT_POSTS)
      .filter((profile) => profile && typeof profile.id === "string" && profile.id.length > 0 && profile.platform)
      .map((profile) => normalizeStoredProfile(profile))
      .filter((profile): profile is CapturedProfile => profile !== null);
    if (valid.length === 0) return result;
    const db = await getDatabase();
    const tx = db.transaction(STORE_PROFILES, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_PROFILES);
    for (const profile of valid) {
      const existing = await requestToPromise<CapturedProfile | undefined>(store.get(profile.id));
      if (!existing) {
        result.created += 1;
        store.put(profile);
        continue;
      }
      result.updated += 1;
      store.put({
        ...existing,
        ...profile,
        viewMs: Math.max(existing.viewMs, profile.viewMs ?? 0),
        visits: Math.max(existing.visits, profile.visits ?? 0),
        firstSeenAt: Math.min(existing.firstSeenAt, profile.firstSeenAt ?? existing.firstSeenAt),
        lastSeenAt: Math.max(existing.lastSeenAt, profile.lastSeenAt ?? 0),
        lastViewMs: Math.max(existing.lastViewMs ?? 0, profile.lastViewMs ?? 0),
        saved: existing.saved || profile.saved === true,
        tags: normalizeTagList([...existing.tags, ...(profile.tags ?? [])]),
      });
    }
    await done;
    notifyChange();
    return result;
  });
}

/** Merge collections by id: the imported name wins only when the local one is a placeholder. */
export function importCollections(collections: Collection[]): Promise<UpsertResult> {
  return serialize(async () => {
    const result: UpsertResult = { created: 0, updated: 0, skipped: 0 };
    const valid = collections
      .slice(0, MAX_COLLECTIONS)
      .map((collection) => normalizeCollection(collection))
      .filter((collection): collection is Collection => collection !== null);
    const db = await getDatabase();
    const tx = db.transaction([STORE_COLLECTIONS, STORE_POSTS], "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_COLLECTIONS);
    for (const collection of valid) {
      const existing = await requestToPromise<Collection | undefined>(store.get(collection.id));
      if (!existing) {
        result.created += 1;
        store.put(collection);
        continue;
      }
      result.updated += 1;
      store.put({
        ...existing,
        description: existing.description || collection.description,
        postIds: Array.from(new Set([...existing.postIds, ...collection.postIds])),
        updatedAt: Date.now(),
      });
    }
    // Posts are imported before collections; if the archive carries the
    // default collection (or the local archive already has one) the saved
    // flags from the posts import must be reflected as members, and imported
    // members must be marked saved.
    const reconciled = await reconcileDefaultCollectionStores(store, tx.objectStore(STORE_POSTS));
    await done;
    if (valid.length > 0 || reconciled) notifyChange();
    return result;
  });
}

/** Merge saved searches by id, keeping the longer query if both exist. */
export function importSavedSearches(searches: SavedSearch[]): Promise<UpsertResult> {
  return serialize(async () => {
    const result: UpsertResult = { created: 0, updated: 0, skipped: 0 };
    const valid = searches
      .slice(0, MAX_SAVED_SEARCHES)
      .map((search) => normalizeSavedSearch(search))
      .filter((search): search is SavedSearch => search !== null);
    if (valid.length === 0) return result;
    const db = await getDatabase();
    const tx = db.transaction(STORE_SEARCHES, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_SEARCHES);
    for (const search of valid) {
      const existing = await requestToPromise<SavedSearch | undefined>(store.get(search.id));
      if (!existing) {
        result.created += 1;
        store.put(search);
        continue;
      }
      result.updated += 1;
      store.put({
        ...existing,
        text: search.text.length > existing.text.length ? search.text : existing.text,
        filters: { ...existing.filters, ...search.filters },
      });
    }
    await done;
    notifyChange();
    return result;
  });
}

/* ------------------------------------------------------------------ */
/* Maintenance                                                          */
/* ------------------------------------------------------------------ */

/**
 * Rewrite records that carry stale derived fields and drop collection entries
 * whose post no longer exists. Never deletes posts or user data; only
 * duplicates and invalid media URLs go away.
 */
export function repairArchive(): Promise<RepairReport> {
  return serialize(async () => {
    const started = Date.now();
    const report: RepairReport = {
      postsScanned: 0,
      postsUpdated: 0,
      profilesScanned: 0,
      profilesUpdated: 0,
      collectionEntriesRemoved: 0,
      mediaEntriesRemoved: 0,
      ms: 0,
    };
    const db = await getDatabase();

    const readTx = db.transaction(STORE_POSTS, "readonly");
    const readDone = transactionDone(readTx);
    const rows = await requestToPromise<CapturedPost[]>(readTx.objectStore(STORE_POSTS).getAll());
    await readDone;
    report.postsScanned = rows.length;

    const liveIds = new Set<string>();
    const updates: CapturedPost[] = [];
    for (const row of rows) {
      liveIds.add(row.id);
      const repaired = repairPostRecord(row);
      if (repaired.changed) {
        updates.push(repaired.post);
        report.mediaEntriesRemoved += repaired.mediaRemoved;
      }
    }

    if (updates.length > 0) {
      const writeTx = db.transaction(STORE_POSTS, "readwrite");
      const writeDone = transactionDone(writeTx);
      const store = writeTx.objectStore(STORE_POSTS);
      for (const post of updates) store.put(post);
      await writeDone;
      report.postsUpdated = updates.length;
    }

    const collectionTx = db.transaction([STORE_COLLECTIONS, STORE_POSTS], "readwrite");
    const collectionDone = transactionDone(collectionTx);
    const collectionStore = collectionTx.objectStore(STORE_COLLECTIONS);
    const collections = await requestToPromise<Collection[]>(collectionStore.getAll());
    for (const collection of collections) {
      const kept = collection.postIds.filter((id) => liveIds.has(id));
      if (kept.length !== collection.postIds.length) {
        report.collectionEntriesRemoved += collection.postIds.length - kept.length;
        collectionStore.put({ ...collection, postIds: kept, updatedAt: Date.now() });
      }
    }
    // Repair also heals saved flags that drifted from the default
    // collection's membership (for archives written before the invariant).
    report.postsUpdated += await reconcileDefaultCollectionStores(
      collectionStore,
      collectionTx.objectStore(STORE_POSTS),
    );
    await collectionDone;

    const profileTx = db.transaction(STORE_PROFILES, "readwrite");
    const profileDone = transactionDone(profileTx);
    const profileStore = profileTx.objectStore(STORE_PROFILES);
    const profiles = await requestToPromise<CapturedProfile[]>(profileStore.getAll());
    report.profilesScanned = profiles.length;
    const avatarCounts = new Map<string, number>();
    for (const profile of profiles) {
      const avatar = safeHttpUrl(profile.avatar ?? "");
      if (!avatar) continue;
      try {
        const key = `${profile.platform}:${new URL(avatar).pathname}`;
        avatarCounts.set(key, (avatarCounts.get(key) ?? 0) + 1);
      } catch {
        // repairProfileAvatar drops unparseable URLs below.
      }
    }
    for (const profile of profiles) {
      const name = repairProfileName(profile.name, profile.handle);
      const loginWall =
        profile.platform === "threads" && isThreadsLoginWallName(profile.name);
      const bio = loginWall ? undefined : repairProfileBio(profile.bio, profile.platform);
      const currentAvatar = profile.avatar || undefined;
      let sharedAvatar = false;
      const currentAvatarUrl = safeHttpUrl(currentAvatar ?? "");
      if (currentAvatarUrl) {
        try {
          const key = `${profile.platform}:${new URL(currentAvatarUrl).pathname}`;
          sharedAvatar = (avatarCounts.get(key) ?? 0) > 1;
        } catch {
          // Invalid URLs are removed by repairProfileAvatar.
        }
      }
      const avatar = repairProfileAvatar(profile, sharedAvatar);
      if (
        name === profile.name &&
        bio === profile.bio &&
        avatar === currentAvatar
      ) {
        continue;
      }
      report.profilesUpdated += 1;
      const repaired: CapturedProfile = {
        ...profile,
        name,
        context: { ...profile.context, sourceName: name },
      };
      if (bio) repaired.bio = bio;
      else delete repaired.bio;
      if (avatar) repaired.avatar = avatar;
      else delete repaired.avatar;
      profileStore.put(repaired);
    }
    await profileDone;

    report.ms = Date.now() - started;
    if (
      report.postsUpdated > 0 ||
      report.profilesUpdated > 0 ||
      report.collectionEntriesRemoved > 0
    ) {
      notifyChange();
    }
    return report;
  });
}

/* ------------------------------------------------------------------ */
/* Collections and saved searches                                      */
/* ------------------------------------------------------------------ */

export async function getCollections(): Promise<Collection[]> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_COLLECTIONS, "readonly");
  const done = transactionDone(tx);
  const rows = await requestToPromise<Collection[]>(tx.objectStore(STORE_COLLECTIONS).getAll());
  await done;
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Create when `id` is absent, otherwise replace the stored collection. */
export function saveCollection(input: Collection): Promise<Collection | undefined> {
  return serialize(async () => {
    const clean = normalizeCollection(input);
    if (!clean) return undefined;
    const db = await getDatabase();
    const tx = db.transaction(STORE_COLLECTIONS, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_COLLECTIONS);
    const existing = await requestToPromise<Collection | undefined>(store.get(clean.id));
    if (!existing) {
      const count = await requestToPromise<number>(store.count());
      if (count >= MAX_COLLECTIONS) {
        await done;
        return undefined;
      }
    }
    const next: Collection = {
      ...clean,
      createdAt: existing?.createdAt ?? clean.createdAt,
      updatedAt: Date.now(),
    };
    store.put(next);
    await done;
    notifyChange();
    return next;
  });
}

export function deleteCollection(id: string): Promise<void> {
  return serialize(async () => {
    const db = await getDatabase();
    const isDefault = id === DEFAULT_COLLECTION_ID;
    const tx = db.transaction(
      isDefault ? [STORE_COLLECTIONS, STORE_POSTS] : STORE_COLLECTIONS,
      "readwrite",
    );
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_COLLECTIONS);
    const existing = await requestToPromise<Collection | undefined>(store.get(id));
    store.delete(id);
    if (isDefault && existing) {
      // The default collection mirrors the saved flag. Removing the
      // collection therefore unsaves every post (including rows whose
      // flag and membership had already drifted apart).
      const posts = await requestToPromise<CapturedPost[]>(tx.objectStore(STORE_POSTS).getAll());
      const postStore = tx.objectStore(STORE_POSTS);
      for (const post of posts) {
        if (post.saved) postStore.put({ ...post, saved: false });
      }
    }
    await done;
    notifyChange();
  });
}

export function addPostsToCollection(id: string, postIds: string[]): Promise<Collection | undefined> {
  return serialize(async () => {
    const db = await getDatabase();
    const isDefault = id === DEFAULT_COLLECTION_ID;
    const tx = db.transaction(
      isDefault ? [STORE_COLLECTIONS, STORE_POSTS] : STORE_COLLECTIONS,
      "readwrite",
    );
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_COLLECTIONS);
    const existing = await requestToPromise<Collection | undefined>(store.get(id));
    if (!existing) {
      await done;
      return undefined;
    }
    const next: Collection = {
      ...existing,
      postIds: Array.from(new Set([...existing.postIds, ...postIds])),
      updatedAt: Date.now(),
    };
    store.put(next);
    if (isDefault) await setSavedFlags(tx.objectStore(STORE_POSTS), postIds, true);
    await done;
    notifyChange();
    return next;
  });
}

export function removePostsFromCollection(id: string, postIds: string[]): Promise<Collection | undefined> {
  return serialize(async () => {
    const db = await getDatabase();
    const isDefault = id === DEFAULT_COLLECTION_ID;
    const tx = db.transaction(
      isDefault ? [STORE_COLLECTIONS, STORE_POSTS] : STORE_COLLECTIONS,
      "readwrite",
    );
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_COLLECTIONS);
    const existing = await requestToPromise<Collection | undefined>(store.get(id));
    if (!existing) {
      await done;
      return undefined;
    }
    const remove = new Set(postIds);
    const next: Collection = {
      ...existing,
      postIds: existing.postIds.filter((postId) => !remove.has(postId)),
      updatedAt: Date.now(),
    };
    store.put(next);
    if (isDefault) await setSavedFlags(tx.objectStore(STORE_POSTS), postIds, false);
    await done;
    notifyChange();
    return next;
  });
}

export async function getSavedSearches(): Promise<SavedSearch[]> {
  const db = await getDatabase();
  const tx = db.transaction(STORE_SEARCHES, "readonly");
  const done = transactionDone(tx);
  const rows = await requestToPromise<SavedSearch[]>(tx.objectStore(STORE_SEARCHES).getAll());
  await done;
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveSavedSearch(input: SavedSearch): Promise<SavedSearch | undefined> {
  return serialize(async () => {
    const clean = normalizeSavedSearch(input);
    if (!clean) return undefined;
    const db = await getDatabase();
    const tx = db.transaction(STORE_SEARCHES, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_SEARCHES);
    const existing = await requestToPromise<SavedSearch | undefined>(store.get(clean.id));
    if (!existing) {
      const count = await requestToPromise<number>(store.count());
      if (count >= MAX_SAVED_SEARCHES) {
        await done;
        return undefined;
      }
    }
    const next: SavedSearch = {
      ...clean,
      createdAt: existing?.createdAt ?? clean.createdAt,
      updatedAt: Date.now(),
    };
    store.put(next);
    await done;
    notifyChange();
    return next;
  });
}

export function deleteSavedSearch(id: string): Promise<void> {
  return serialize(async () => {
    const db = await getDatabase();
    const tx = db.transaction(STORE_SEARCHES, "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(STORE_SEARCHES).delete(id);
    await done;
    notifyChange();
  });
}
