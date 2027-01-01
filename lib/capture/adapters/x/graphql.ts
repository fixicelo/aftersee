import { safeHttpUrl } from "../../../url";
import {
  MAX_AUTHOR_LENGTH,
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_PER_POST,
  MAX_TEXT_LENGTH,
} from "../../../validate";
import type { MediaRef, PostDraft, PostStats, QuotedRef } from "../../../types";

/**
 * X's private GraphQL responses are read in the MAIN content-script world and
 * sent to this module as a small, normalized, in-memory snapshot. Nothing here
 * stores the raw response, cookies, headers, or tokens.
 *
 * Responses can keep the canonical copy under `details` / `note_tweet` /
 * `counts`, or under `alternate`. Both shapes are read because cached and
 * rolled-out responses can differ.
 */

export const X_GRAPHQL_CHANNEL = "aftersee:x-graphql";
export const X_GRAPHQL_VERSION = 1;
export const X_GRAPHQL_MAX_POSTS = 400;
export const X_GRAPHQL_MAX_RESPONSE_CHARS = 10_000_000;

export interface XGraphqlAuthor {
  id?: string;
  handle?: string;
  name?: string;
}

export interface XGraphqlPost {
  id: string;
  /** Immediate quoted post's rest_id, when the payload links one. */
  quotedId?: string;
  /**
   * The post this tweet directly answers. This link is independent of the
   * opened conversation id: the conversation can be several replies deep.
   */
  replyToId?: string;
  /** The answered post's author handle, when the payload includes it. */
  replyToHandle?: string;
  text?: string;
  lang?: string;
  createdAtMs?: number;
  author?: XGraphqlAuthor;
  stats?: PostStats;
  media?: MediaRef[];
}

export interface XGraphqlRecordsMessage {
  channel: typeof X_GRAPHQL_CHANNEL;
  version: typeof X_GRAPHQL_VERSION;
  kind: "records";
  records: XGraphqlPost[];
}

export interface XGraphqlRequestMessage {
  channel: typeof X_GRAPHQL_CHANNEL;
  version: typeof X_GRAPHQL_VERSION;
  kind: "request";
}

export type XGraphqlMessage = XGraphqlRecordsMessage | XGraphqlRequestMessage;

type UnknownRecord = Record<string, unknown>;
type NumericStat = "reactions" | "comments" | "shares" | "reposts" | "views" | "collects" | "quotes";

function record(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

const X_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/**
 * X's GraphQL display copy is HTML-escaped. Decode in one pass (the
 * replacement is never rescanned), so "&amp;lt;" becomes literal "&lt;".
 */
function decodeXEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, name: string) => {
    if (name[0] !== "#") return X_HTML_ENTITIES[name.toLowerCase()] ?? match;
    const hex = name[1] === "x" || name[1] === "X";
    const codePoint = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isSafeInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return match;
    return String.fromCodePoint(codePoint);
  });
}

function nonNegativeInt(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === "string" && /^\d{1,16}$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** X rest_ids exceed JavaScript's safe integer range; keep them as strings. */
function idString(value: unknown): string | undefined {
  if (typeof value === "string" && /^\d{1,30}$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return undefined;
}

function handle(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,30}$/.test(value) ? value : undefined;
}

function authorName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = decodeXEntities(value).trim();
  return trimmed.length > 0 ? trimmed.slice(0, MAX_AUTHOR_LENGTH) : undefined;
}

function language(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(value)
    ? value
    : undefined;
}

function displayRange(value: unknown): [number, number] | null {
  const pair = array(value);
  const start = nonNegativeInt(pair[0]);
  const end = nonNegativeInt(pair[1]);
  return start !== undefined && end !== undefined && end > start ? [start, end] : null;
}

function cleanCandidate(raw: string | undefined, range?: unknown): string | undefined {
  if (!raw) return undefined;
  let result = raw;
  const bounds = displayRange(range);
  // display_text_range excludes X's trailing media t.co URL from full_text.
  if (bounds && bounds[0] < result.length && bounds[1] <= result.length) {
    result = result.slice(bounds[0], bounds[1]);
  }
  result = decodeXEntities(result).replace(/\r\n?/g, "\n").trim();
  return result.length > 0 ? result.slice(0, MAX_TEXT_LENGTH) : undefined;
}

function stripTrailingMediaLink(candidate: string | undefined, mediaItems: UnknownRecord[]): string | undefined {
  if (!candidate) return undefined;
  let result = candidate.trimEnd();
  for (const item of mediaItems) {
    const rawLink = text(item.url);
    const link = rawLink ? decodeXEntities(rawLink) : undefined;
    if (!link || !/^https:\/\/t\.co\/[A-Za-z0-9]+$/.test(link)) continue;
    if (result.endsWith(link)) result = result.slice(0, -link.length).trimEnd();
  }
  return result.length > 0 ? result.slice(0, MAX_TEXT_LENGTH) : undefined;
}

function tweetText(node: UnknownRecord, alternate: UnknownRecord, mediaItems: UnknownRecord[]): string | undefined {
  const details = record(node.details);
  const noteResult = record(record(record(node.note_tweet)?.note_tweet_results)?.result);
  const candidates = [
    cleanCandidate(text(noteResult?.text), noteResult?.display_text_range),
    cleanCandidate(text(details?.full_text), details?.display_text_range),
    cleanCandidate(text(alternate.full_text), alternate.display_text_range),
  ];
  let best: string | undefined;
  for (const candidate of candidates) {
    const cleaned = stripTrailingMediaLink(candidate, mediaItems);
    if (cleaned && (!best || cleaned.length > best.length)) best = cleaned;
  }
  return best;
}

function tweetStats(node: UnknownRecord, alternate: UnknownRecord): PostStats | undefined {
  const counts = record(node.counts);
  const views = record(node.views);
  const pick = (key: string): number | undefined =>
    nonNegativeInt(counts?.[key]) ?? nonNegativeInt(alternate[key]);
  const stats: PostStats = {};
  const mapping: Array<[NumericStat, string]> = [
    ["reactions", "favorite_count"],
    ["comments", "reply_count"],
    ["reposts", "retweet_count"],
    ["collects", "bookmark_count"],
    ["quotes", "quote_count"],
  ];
  for (const [field, key] of mapping) {
    const value = pick(key);
    if (value !== undefined) stats[field] = value;
  }
  const viewCount = nonNegativeInt(views?.count) ?? nonNegativeInt(node.views_count);
  if (viewCount !== undefined) stats.views = viewCount;
  return Object.keys(stats).length > 0 ? stats : undefined;
}

function tweetAuthor(node: UnknownRecord): XGraphqlAuthor | undefined {
  const user = record(record(record(node.core)?.user_results)?.result);
  const core = record(user?.core);
  const alternate = record(user?.legacy);
  const result: XGraphqlAuthor = {};
  const id = idString(user?.rest_id);
  const screenName = handle(core?.screen_name) ?? handle(alternate?.screen_name);
  const name = authorName(core?.name) ?? authorName(alternate?.name);
  if (id !== undefined) result.id = id;
  if (screenName) result.handle = screenName;
  if (name) result.name = name;
  return Object.keys(result).length > 0 ? result : undefined;
}

function quotedPostId(value: unknown, ownerId: string): string | undefined {
  const wrapper = record(value);
  if (!wrapper) return undefined;
  let candidate = idString(wrapper.rest_id);
  if (!candidate || candidate === ownerId) {
    const result = record(wrapper.result);
    const node = result?.__typename === "TweetWithVisibilityResults" ? record(result.tweet) : result;
    candidate = idString(node?.rest_id);
  }
  // A wrapper repeating its owner's id is not a reference to another post.
  return candidate && candidate !== ownerId ? candidate : undefined;
}

function quotedPostReference(node: UnknownRecord, alternate: UnknownRecord, ownerId: string): string | undefined {
  const candidates = [
    node.quoted_tweet_results,
    node.quoted_status_result,
    alternate.quoted_tweet_results,
    alternate.quoted_status_result,
    node.nested_quoted_tweet_results,
  ];
  for (const value of candidates) {
    const id = quotedPostId(value, ownerId);
    if (id) return id;
  }
  return undefined;
}

function replyToPostReference(
  node: UnknownRecord,
  alternate: UnknownRecord,
  ownerId: string,
): string | undefined {
  // Current GraphQL: reply_to_results.rest_id (the same wrapper shape as a
  // quoted result). Some responses carry the parent id on the tweet itself.
  const modern = quotedPostId(node.reply_to_results, ownerId);
  if (modern) return modern;
  for (const value of [alternate.in_reply_to_status_id_str, alternate.in_reply_to_status_id]) {
    const candidate = idString(value);
    if (candidate && candidate !== ownerId) return candidate;
  }
  return undefined;
}

function replyToAuthorHandle(node: UnknownRecord, alternate: UnknownRecord): string | undefined {
  const result = record(record(node.reply_to_user_results)?.result);
  return (
    handle(record(result?.core)?.screen_name) ??
    handle(record(result?.legacy)?.screen_name) ??
    handle(alternate.in_reply_to_screen_name)
  );
}

function tweetMedia(node: UnknownRecord, alternate: UnknownRecord): MediaRef[] | undefined {
  const extended = record(alternate.extended_entities);
  const entities = record(node.entities) ?? record(alternate.entities);
  const modern = array(node.media_entities2);
  const items =
    modern.length > 0
      ? modern
      : array(extended?.media).length > 0
        ? array(extended?.media)
        : array(entities?.media);
  const out: MediaRef[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const item = record(raw);
    if (!item) continue;
    const type = text(item.type);
    const rawUrl = text(item.media_url_https);
    const url = safeHttpUrl(rawUrl ? decodeXEntities(rawUrl) : undefined);
    if (!url || !type || !["photo", "video", "animated_gif"].includes(type)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const original = record(item.original_info);
    const width = nonNegativeInt(original?.width);
    const height = nonNegativeInt(original?.height);
    const alt =
      typeof item.ext_alt_text === "string"
        ? decodeXEntities(item.ext_alt_text).trim().slice(0, MAX_MEDIA_ALT_LENGTH)
        : "";
    out.push({
      url,
      kind: type === "photo" ? "image" : "poster",
      ...(alt ? { alt } : {}),
      ...(width && height ? { width, height } : {}),
    });
    if (out.length >= MAX_MEDIA_PER_POST) break;
  }
  return out.length > 0 ? out : undefined;
}

function normalizeTweetNode(raw: unknown): XGraphqlPost | undefined {
  let node = record(raw);
  if (!node) return undefined;
  if (node.__typename === "TweetWithVisibilityResults") node = record(node.tweet);
  if (!node || node.__typename === "TweetTombstone") return undefined;
  // The response also contains User and other rest_id-bearing objects. Users
  // have their own alternate.created_at (account creation), which must never be
  // mistaken for a post timestamp or allowed to evict real tweets from LRU.
  if (typeof node.__typename === "string" && node.__typename !== "Tweet") return undefined;
  const id = idString(node.rest_id);
  if (id === undefined) return undefined;
  const alternate = record(node.legacy) ?? {};
  const hasTweetShape =
    node.__typename === "Tweet" ||
    typeof alternate.full_text === "string" ||
    typeof record(node.details)?.full_text === "string" ||
    record(node.note_tweet) !== null ||
    record(node.counts) !== null ||
    Array.isArray(node.media_entities2);
  if (!hasTweetShape) return undefined;
  const alternateMedia = record(alternate.extended_entities);
  const alternateEntities = record(alternate.entities);
  const entityMedia = array(record(node.entities)?.media);
  const mediaItems = [
    ...array(node.media_entities2),
    ...array(alternateMedia?.media),
    ...entityMedia,
    ...array(alternateEntities?.media),
  ].flatMap((item) => {
    const rec = record(item);
    return rec ? [rec] : [];
  });
  const body = tweetText(node, alternate, mediaItems);
  const stats = tweetStats(node, alternate);
  const author = tweetAuthor(node);
  const media = tweetMedia(node, alternate);
  const alternateCreatedAt = typeof alternate.created_at === "string" ? Date.parse(alternate.created_at) : Number.NaN;
  const createdAtMs =
    nonNegativeInt(node.created_at_ms) ??
    nonNegativeInt(record(node.details)?.created_at_ms) ??
    (Number.isFinite(alternateCreatedAt) && alternateCreatedAt >= 0 ? Math.trunc(alternateCreatedAt) : undefined);
  const lang = language(alternate.lang);
  const quotedId = quotedPostReference(node, alternate, id);
  const replyToId = replyToPostReference(node, alternate, id);
  const replyToHandle = replyToAuthorHandle(node, alternate);
  // Some timeline entries only carry a rest_id and an opaque author id. They
  // are not capture evidence and must not take space in the bounded cache.
  if (!body && !stats && !media && createdAtMs === undefined && !author?.handle && !author?.name) return undefined;
  return {
    id,
    ...(quotedId ? { quotedId } : {}),
    ...(replyToId ? { replyToId } : {}),
    ...(replyToHandle ? { replyToHandle } : {}),
    ...(body ? { text: body } : {}),
    ...(lang ? { lang } : {}),
    ...(createdAtMs !== undefined ? { createdAtMs } : {}),
    ...(author ? { author } : {}),
    ...(stats ? { stats } : {}),
    ...(media ? { media } : {}),
  };
}

function richness(post: XGraphqlPost): number {
  return (
    (post.text?.length ?? 0) +
    Object.keys(post.stats ?? {}).length * 16 +
    Object.keys(post.author ?? {}).length * 8 +
    (post.media?.length ?? 0) * 16 +
    (post.createdAtMs !== undefined ? 8 : 0) +
    (post.quotedId !== undefined ? 8 : 0) +
    (post.replyToId !== undefined ? 8 : 0) +
    (post.replyToHandle !== undefined ? 4 : 0)
  );
}

/**
 * Collect tweet-shaped nodes from any timeline/detail/search payload. The
 * walk is bounded and identity-keyed, so a large unrelated payload cannot
 * recurse forever or produce duplicate records.
 */
export function extractXGraphqlPosts(payload: unknown): XGraphqlPost[] {
  const posts = new Map<string, XGraphqlPost>();
  const seen = new Set<object>();
  const stack: unknown[] = [payload];
  let visited = 0;
  while (stack.length > 0 && visited < 200_000) {
    const current = stack.pop();
    visited += 1;
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index]);
      continue;
    }
    const rec = record(current);
    if (!rec || seen.has(rec)) continue;
    seen.add(rec);
    const post = normalizeTweetNode(rec);
    if (post) {
      const previous = posts.get(post.id);
      if (!previous || richness(post) >= richness(previous)) posts.set(post.id, post);
    }
    for (const value of Object.values(rec)) {
      if (typeof value === "object" && value !== null) stack.push(value);
    }
  }
  return [...posts.values()];
}

export function parseXGraphqlResponseText(raw: string): XGraphqlPost[] {
  if (raw.length === 0 || raw.length > X_GRAPHQL_MAX_RESPONSE_CHARS) return [];
  try {
    return extractXGraphqlPosts(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

const X_GRAPHQL_TWEET_OPERATIONS = new Set([
  "HomeTimeline",
  "HomeLatestTimeline",
  "TweetDetail",
  "TweetResultByRestId",
  "UserTweets",
  "UserTweetsAndReplies",
  "UserMedia",
  "SearchTimeline",
  "Bookmarks",
  "Likes",
  "ListLatestTweetsTimeline",
  "ListTweetsTimeline",
  "CommunityTweetsTimeline",
  "GenericTimelineById",
  "GenericTimelineByRestId",
]);

/**
 * Only read tweet-bearing GraphQL operations on X's API hosts. This keeps
 * unrelated private API traffic (including direct messages) out of the bridge.
 */
export function isXTweetGraphqlUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw, "https://x.com/");
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (host !== "api.x.com" && host !== "api.twitter.com") return false;
  const path = url.pathname.match(/^\/graphql\/[A-Za-z0-9_-]+\/([A-Za-z0-9_]+)\/?$/);
  return path !== null && X_GRAPHQL_TWEET_OPERATIONS.has(path[1]!);
}

function sanitizeStats(value: unknown): PostStats | undefined {
  const rec = record(value);
  if (!rec) return undefined;
  const out: PostStats = {};
  const fields: NumericStat[] = [
    "reactions",
    "comments",
    "shares",
    "reposts",
    "views",
    "collects",
    "quotes",
  ];
  for (const field of fields) {
    const parsed = nonNegativeInt(rec[field]);
    if (parsed !== undefined) out[field] = parsed;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeMedia(value: unknown): MediaRef[] | undefined {
  const out: MediaRef[] = [];
  const seen = new Set<string>();
  for (const raw of array(value)) {
    const item = record(raw);
    if (!item) continue;
    const url = safeHttpUrl(text(item.url));
    if (!url || seen.has(url) || out.length >= MAX_MEDIA_PER_POST) continue;
    const kind = item.kind;
    if (kind !== "image" && kind !== "video" && kind !== "poster") continue;
    seen.add(url);
    const width = nonNegativeInt(item.width);
    const height = nonNegativeInt(item.height);
    const alt = typeof item.alt === "string" ? item.alt.trim().slice(0, MAX_MEDIA_ALT_LENGTH) : "";
    out.push({
      url,
      kind,
      ...(alt ? { alt } : {}),
      ...(width && height ? { width, height } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

/** Validate everything arriving from the page; message senders are untrusted. */
export function sanitizeXGraphqlPost(value: unknown): XGraphqlPost | undefined {
  const rec = record(value);
  if (!rec) return undefined;
  const id = idString(rec.id);
  if (id === undefined) return undefined;
  const rawText = typeof rec.text === "string" ? rec.text.replace(/\r\n?/g, "\n").trim() : "";
  const body = rawText.length > 0 ? rawText.slice(0, MAX_TEXT_LENGTH) : undefined;
  const createdAtMs = nonNegativeInt(rec.createdAtMs);
  const lang = language(rec.lang);
  const authorInput = record(rec.author);
  const author: XGraphqlAuthor = {};
  const authorId = idString(authorInput?.id);
  const screenName = handle(authorInput?.handle);
  const name = authorName(authorInput?.name);
  if (authorId !== undefined) author.id = authorId;
  if (screenName) author.handle = screenName;
  if (name) author.name = name;
  const stats = sanitizeStats(rec.stats);
  const media = sanitizeMedia(rec.media);
  const quotedCandidate = idString(rec.quotedId);
  const quotedId = quotedCandidate && quotedCandidate !== id ? quotedCandidate : undefined;
  const replyToCandidate = idString(rec.replyToId);
  const replyToId = replyToCandidate && replyToCandidate !== id ? replyToCandidate : undefined;
  const replyToHandle = handle(rec.replyToHandle);
  if (!body && !stats && !media && createdAtMs === undefined && !screenName && !name) return undefined;
  return {
    id,
    ...(quotedId ? { quotedId } : {}),
    ...(replyToId ? { replyToId } : {}),
    ...(replyToHandle ? { replyToHandle } : {}),
    ...(body ? { text: body } : {}),
    ...(lang ? { lang } : {}),
    ...(createdAtMs !== undefined ? { createdAtMs } : {}),
    ...(Object.keys(author).length > 0 ? { author } : {}),
    ...(stats ? { stats } : {}),
    ...(media ? { media } : {}),
  };
}

const cached = new Map<string, XGraphqlPost>();

export function xGraphqlRecord(id: string): XGraphqlPost | undefined {
  return cached.get(id);
}

export function ingestXGraphqlPosts(values: unknown): void {
  if (!Array.isArray(values)) return;
  for (const value of values) {
    const post = sanitizeXGraphqlPost(value);
    if (!post) continue;
    cached.delete(post.id);
    cached.set(post.id, post);
  }
  while (cached.size > X_GRAPHQL_MAX_POSTS) {
    const oldest = cached.keys().next().value;
    if (oldest === undefined) break;
    cached.delete(oldest);
  }
}

export function clearXGraphqlRecords(): void {
  cached.clear();
}

/**
 * Isolated-world end of the bridge. It installs before the first capture scan,
 * asks MAIN for its current snapshot (SPA navigation usually retains prior
 * responses), then receives one small message per new response.
 */
export function installXGraphqlReceiver(win: Window = window): () => void {
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== win) return;
    const data = record(event.data);
    if (
      !data ||
      data.channel !== X_GRAPHQL_CHANNEL ||
      data.version !== X_GRAPHQL_VERSION ||
      data.kind !== "records"
    ) {
      return;
    }
    ingestXGraphqlPosts(data.records);
  };
  win.addEventListener("message", onMessage);
  try {
    const request: XGraphqlRequestMessage = {
      channel: X_GRAPHQL_CHANNEL,
      version: X_GRAPHQL_VERSION,
      kind: "request",
    };
    win.postMessage(request, "*");
  } catch {
    // A missing postMessage (or a sandboxed test window) still leaves live records working.
  }
  return () => win.removeEventListener("message", onMessage);
}

function comparable(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function extendsVisible(candidate: string, visible: string): boolean {
  const full = comparable(candidate);
  const current = comparable(visible);
  if (!full) return false;
  if (!current) return true;
  if (full.length <= current.length) return false;
  const withoutEllipsis = current.replace(/(?:…|\.\.\.)$/u, "").trimEnd();
  return withoutEllipsis.length > 0 && full.startsWith(withoutEllipsis);
}

/**
 * The anchor-less 2026 quote card can truncate its copy and omits the quoted
 * status link. The outer GraphQL node names its immediate quoted post, whose
 * own normalized record can fill those gaps without crossing into another id.
 */
function applyXGraphqlQuoted(ref: QuotedRef, record: XGraphqlPost): QuotedRef {
  const next: QuotedRef = { ...ref };
  if (!next.externalId) next.externalId = record.id;
  if (record.createdAtMs !== undefined) next.postedAt = record.createdAtMs;
  if (record.stats) next.stats = { ...ref.stats, ...record.stats };
  const translated = Boolean(ref.translatedFrom || ref.sourceText);
  if (!translated && record.lang && !ref.lang) next.lang = record.lang;
  if (record.author) {
    const author = { ...ref.author };
    if (!author.id && record.author.id) author.id = record.author.id;
    if (!author.handle && record.author.handle) author.handle = record.author.handle;
    if ((!author.name || author.name === "Unknown") && record.author.name) author.name = record.author.name;
    if (!author.url && author.handle) author.url = `https://x.com/${author.handle}`;
    next.author = author;
  }
  const handle = next.author.handle?.replace(/^@/, "");
  if (!next.url && handle) next.url = `https://x.com/${handle}/status/${record.id}`;
  if (record.media && ref.media.length === 0) next.media = record.media;
  if (record.text) {
    if (translated) {
      if (!ref.sourceText || extendsVisible(record.text, ref.sourceText)) {
        const original = ref.sourceText && ref.sourceText.length >= record.text.length ? ref.sourceText : record.text;
        next.sourceText = original.slice(0, MAX_TEXT_LENGTH);
      }
    } else if (!ref.text || extendsVisible(record.text, ref.text)) {
      next.text = record.text;
    }
  }
  return next;
}

function xGraphqlReference(record: XGraphqlPost): QuotedRef {
  const handle = record.author?.handle;
  const author = {
    name: record.author?.name ?? handle ?? "Unknown",
    ...(handle ? { handle } : {}),
    ...(record.author?.id ? { id: record.author.id } : {}),
  };
  return applyXGraphqlQuoted(
    {
      platform: "x",
      externalId: record.id,
      url: handle ? `https://x.com/${handle}/status/${record.id}` : null,
      author,
      text: "",
      media: [],
    },
    record,
  );
}

/**
 * Merge one normalized X record into a rendered card draft.
 *
 * - Exact API counters and creation milliseconds supersede rounded/DOM values.
 * - Structured text only extends a visibly incomplete copy. A translated card
 *   keeps its visible translation and may receive the canonical original in
 *   `sourceText`; the original never replaces the visible translation.
 * - Author/media are additive, so a complete DOM value is never overwritten.
 */
export function applyXGraphqlRecord(
  draft: PostDraft,
  record: XGraphqlPost,
  options: { translated?: boolean } = {},
): PostDraft {
  if (draft.externalId !== record.id) return draft;
  const next: PostDraft = { ...draft };
  if (record.createdAtMs !== undefined) next.postedAt = record.createdAtMs;
  if (record.stats) next.stats = { ...draft.stats, ...record.stats };
  if (!options.translated && record.lang && !draft.lang) next.lang = record.lang;

  if (record.author) {
    const author = { ...draft.author };
    if (!author.id && record.author.id) author.id = record.author.id;
    if (!author.handle && record.author.handle) author.handle = record.author.handle;
    if ((!author.name || author.name === "Unknown") && record.author.name) author.name = record.author.name;
    if (!author.url && author.handle) author.url = `https://x.com/${author.handle}`;
    next.author = author;
  }

  if (record.media && draft.media.length === 0) next.media = record.media;

  if (record.text) {
    if (options.translated) {
      if (!draft.sourceText || extendsVisible(record.text, draft.sourceText)) {
        const original = draft.sourceText && draft.sourceText.length >= record.text.length
          ? draft.sourceText
          : record.text;
        next.sourceText = original.slice(0, MAX_TEXT_LENGTH);
      }
    } else if (!options.translated && (draft.text.length === 0 || extendsVisible(record.text, draft.text))) {
      next.text = record.text;
    }
  }
  if (record.quotedId && draft.quoted) {
    const quotedRecord = cached.get(record.quotedId);
    if (quotedRecord?.id === record.quotedId) next.quoted = applyXGraphqlQuoted(draft.quoted, quotedRecord);
  }
  if (draft.replyToId) {
    if (record.replyToHandle) next.replyTo = [record.replyToHandle];
    if (record.replyToId) {
      const parentRecord = cached.get(record.replyToId);
      if (parentRecord?.id === record.replyToId) next.replyToPost = xGraphqlReference(parentRecord);
    }
  }
  return next;
}
