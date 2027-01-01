import { foldCJK, pinyinInitialsByRun } from "./text";
import type { CapturedPost, DayCount, Platform, PostKind } from "./types";
import { getLocale } from "./i18n-core";

/**
 * Retrieval, not ranking for its own sake.
 *
 * People come back to the archive with a partial memory: a name fragment, one
 * word from the caption, "it had a photo", "it was in a group", "it was an
 * ad". The query language below is designed around those cues:
 *
 *   from:mira        author name or handle fragment
 *   platform:x       platform (x, xhs, fb, ig, threads, reddit, web)
 *   tag:japan  #japan
 *   has:image        image / video / none
 *   is:ad            ad / organic / group / forum / saved / reel ...
 *   in:group         seen in a group or forum
 *   quoted:museum    only inside the post's quoted/reposted block
 *   has:quote        only posts that quote another post
 *   after:<YYYY-MM-DD> before:<YYYY-MM-DD>   date bounds
 *   japan OR korea   either term (OR binds tighter than the space-AND;
 *                    quote "OR" to search for the word itself)
 *   "exact phrase"   phrase
 *   -word            exclude
 *
 * Free text is CJK-aware: a run such as 咖啡店 is expanded into overlapping
 * bigrams, so a partial memory of the characters matches without needing a
 * word-segmentation dictionary.
 *
 * Retrieval also survives the way people type: traditional and simplified
 * characters fold together (台灣 finds 台湾), and a Latin query of 2–12
 * letters also matches pinyin initials anchored at a CJK run boundary
 * (zgrm → 中國人民). Quoted content matches at reduced weight unless the
 * `quoted:` operator asks for it explicitly.
 *
 * Pinyin limits worth knowing: it is initials-only (no full pinyin), uses the
 * first reading of polyphonic characters, and only fires when the query is
 * pure ASCII letters and the post actually contains Han characters — so a
 * two-letter Latin query never invents a match in an English archive.
 */

export type SortKey = "recent" | "seen" | "oldest" | "author" | "relevance";
export type MediaFilter = "any" | "image" | "video" | "none";
export type AdFilter = "any" | "only" | "exclude";
export type ForumFilter = "any" | "only" | "exclude";

export interface PostQuery {
  text?: string;
  platforms?: Platform[];
  kinds?: PostKind[];
  authors?: string[];
  savedOnly?: boolean;
  taggedOnly?: boolean;
  /** Structured counterpart of the `has:quote` operator, for the filter panel. */
  quotedOnly?: boolean;
  tags?: string[];
  media?: MediaFilter;
  ad?: AdFilter;
  forum?: ForumFilter;
  since?: number | null;
  until?: number | null;
  /** Filter on when a post was last seen, independent of its first-capture window. */
  seenSince?: number | null;
  seenUntil?: number | null;
  sort?: SortKey;
}

export interface ParsedQuery {
  raw: string;
  /** Free text after operators were removed. Used for display. */
  text: string;
  terms: string[];
  phrases: string[];
  /** `quoted:<term>` — must appear inside the post's quoted block. */
  quotedTerms: string[];
  /** `-quoted:<term>` — excluded from the quoted block only. */
  excludeQuotedTerms: string[];
  authorTerms: string[];
  excludeTerms: string[];
  platforms: Platform[];
  kinds: PostKind[];
  tags: string[];
  /** Negative operators (`-platform:x`, `-is:ad`, `-tag:japan`). */
  excludePlatforms: Platform[];
  excludeKinds: PostKind[];
  excludeTags: string[];
  excludeMedia: MediaFilter;
  excludeAd: boolean;
  excludeForum: boolean;
  /** `has:quote` / `-has:quote`. */
  quotedOnly: boolean;
  excludeQuoted: boolean;
  media: MediaFilter;
  ad: AdFilter;
  forum: ForumFilter;
  savedOnly: boolean;
  taggedOnly: boolean;
  since: number | null;
  until: number | null;
  hasOperators: boolean;
  /**
   * Present only when the query contains OR: each outer entry is an AND-set
   * whose alternatives (inner entries) are OR-ed. Every set must match and one
   * alternative in each set must match. Matching uses these per alternative;
   * the flat fields above are the union used for display and highlighting.
   */
  groups?: ParsedQuery[][];
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/u;
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF\u2060]/g;
const EDGE_PUNCT = /^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$/gu;
/** A Latin-only query this long can be pinyin initials, e.g. zgrm. */
const PINYIN_QUERY = /^[a-z]{2,12}$/;
/** Quoted content is context, not the post's own words: match at 60% weight. */
const QUOTED_WEIGHT = 0.6;
const PINYIN_BODY_HIT = 1.2;
const PINYIN_AUTHOR_HIT = 4.2;
const PINYIN_TAG_HIT = 3;

const NORMALIZE_CACHE_LIMIT = 1024;
const normalizeCache = new Map<string, string>();

export function normalizeForSearch(input: string): string {
  const cached = normalizeCache.get(input);
  if (cached !== undefined) return cached;
  const normalized = input
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(ZERO_WIDTH, "")
    .replace(/\s+/g, " ")
    .trim();
  if (normalizeCache.size >= NORMALIZE_CACHE_LIMIT) normalizeCache.clear();
  normalizeCache.set(input, normalized);
  return normalized;
}

/**
 * Search comparison form: normalize a query or a haystack, then fold traditional
 * characters to simplified so scripts are interchangeable. Kept separate from
 * `normalizeForSearch` (which also seeds profile ids) so both sides fold only
 * where matching happens.
 */
function foldForSearch(input: string): string {
  return foldCJK(normalizeForSearch(input));
}

function isCjk(value: string): boolean {
  return CJK.test(value);
}

/**
 * Fold text exactly like `normalizeForSearch`, but keep a map from every folded
 * character back to its original index so highlights land on the right glyphs
 * even when NFKD expands or drops characters (Café → cafe, ﬁ → fi).
 */
function foldWithMap(input: string): { folded: string; map: number[] } {
  const map: number[] = [];
  let folded = "";
  for (let index = 0; index < input.length; index += 1) {
    const piece = input[index]!
      .normalize("NFKC")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(ZERO_WIDTH, "");
    if (!piece) continue;
    folded += piece;
    for (let offset = 0; offset < piece.length; offset += 1) map.push(index);
  }
  // foldCJK maps one Han code unit to one code unit, so indices stay aligned.
  return { folded: foldCJK(folded), map };
}

/** Split a mixed string into CJK runs and Latin/other runs. */
function runs(input: string): string[] {
  return (
    input.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu,
    ) ?? []
  );
}

/**
 * One user-visible chunk to match terms. CJK runs become overlapping bigrams
 * (a contiguous phrase requires every bigram), long runs keep the full phrase
 * as well so someone can paste a whole sentence.
 */
function termsForChunk(chunk: string): string[] {
  const cleaned = chunk.replace(EDGE_PUNCT, "");
  if (!cleaned) return [];
  const normalized = foldForSearch(cleaned);
  if (!normalized) return [];

  if (!isCjk(normalized)) return [normalized];

  const chars = Array.from(normalized);
  if (chars.length === 1) return [normalized];
  // A pasted sentence should match as one exact run rather than 24 loose bigrams.
  if (chars.length > 24) return [normalized];
  const out = new Set<string>();
  for (let index = 0; index < chars.length - 1 && out.size < 24; index += 1) {
    out.add(`${chars[index]}${chars[index + 1]}`);
  }
  return Array.from(out);
}

function pushUnique(target: string[], value: string): void {
  if (value && !target.includes(value)) target.push(value);
}

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function endOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(23, 59, 59, 999);
  return date.getTime();
}

function parseDate(value: string, edge: "start" | "end"): number | null {
  const raw = value.trim().toLowerCase();
  if (!raw) return null;

  const now = Date.now();
  if (raw === "today") return edge === "start" ? startOfDay(now) : endOfDay(now);
  if (raw === "yesterday") {
    const date = new Date(now);
    date.setDate(date.getDate() - 1);
    return edge === "start" ? startOfDay(date.getTime()) : endOfDay(date.getTime());
  }

  const relative = raw.match(/^(\d+)\s*(d|day|days|w|week|weeks|m|month|months)$/);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2]!;
    const date = new Date(now);
    if (unit.startsWith("d")) date.setDate(date.getDate() - amount);
    else if (unit.startsWith("w")) date.setDate(date.getDate() - amount * 7);
    else date.setMonth(date.getMonth() - amount);
    return edge === "start" ? startOfDay(date.getTime()) : endOfDay(now);
  }

  const iso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    const date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (Number.isNaN(date.getTime())) return null;
    return edge === "start" ? startOfDay(date.getTime()) : endOfDay(date.getTime());
  }

  return null;
}

const PLATFORM_ALIASES: Record<string, Platform> = {
  fb: "facebook",
  facebook: "facebook",
  ig: "instagram",
  instagram: "instagram",
  threads: "threads",
  th: "threads",
  x: "x",
  twitter: "x",
  tweet: "x",
  reddit: "reddit",
  rd: "reddit",
  xhs: "xiaohongshu",
  xiaohongshu: "xiaohongshu",
  小紅書: "xiaohongshu",
  小红书: "xiaohongshu",
  web: "web",
};

function parsePlatforms(value: string): Platform[] {
  const out: Platform[] = [];
  for (const piece of value.split(/[,+]/)) {
    const platform = PLATFORM_ALIASES[piece.trim().toLowerCase()];
    if (platform) pushUnique(out, platform);
  }
  return out;
}

const KIND_ALIASES: Record<string, PostKind> = {
  post: "post",
  posts: "post",
  reel: "reel",
  reels: "reel",
  video: "video",
  videos: "video",
  photo: "photo",
  photos: "photo",
  image: "photo",
  images: "photo",
  story: "story",
  stories: "story",
  thread: "thread",
  threads: "thread",
  note: "note",
  notes: "note",
};

function parseMedia(value: string): MediaFilter {
  const key = value.trim().toLowerCase();
  if (["image", "images", "photo", "photos", "pic", "圖", "图", "有圖", "有图"].includes(key)) return "image";
  if (["video", "videos", "reel", "reels", "影片", "視頻", "视频"].includes(key)) return "video";
  if (["none", "text", "no", "無圖", "无图", "冇圖", "冇图", "純文字", "纯文字"].includes(key)) return "none";
  return "any";
}

const QUOTE_ALIASES = ["quote", "quotes", "quoted", "quote-post", "引用", "轉引", "转引", "轉貼", "转贴"];

function parseQuoteFlag(value: string): "only" | "any" {
  return QUOTE_ALIASES.includes(value.trim().toLowerCase()) ? "only" : "any";
}

function parseAd(value: string): AdFilter {
  const key = value.trim().toLowerCase();
  if (["ad", "ads", "sponsored", "promoted", "廣告", "广告", "贊助", "赞助"].includes(key)) return "only";
  if (["organic", "no", "none", "非廣告", "非广告", "自然"].includes(key)) return "exclude";
  return "any";
}

function parseForum(value: string): ForumFilter {
  const key = value.trim().toLowerCase();
  if (["group", "groups", "forum", "forums", "discussion", "討論區", "讨论区", "群組", "群组"].includes(key)) {
    return "only";
  }
  if (["feed", "home", "not", "no", "非討論區", "非讨论区"].includes(key)) return "exclude";
  return "any";
}

interface QueryToken {
  kind: "phrase" | "word";
  value: string;
}

/** Split on whitespace while keeping quoted phrases whole. */
function tokenizeQuery(input: string): QueryToken[] {
  const tokens: QueryToken[] = [];
  const matcher = /"([^"]+)"|“([^”]+)”|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(input)) !== null) {
    const phrase = match[1] ?? match[2];
    if (phrase) {
      tokens.push({ kind: "phrase", value: phrase });
      continue;
    }
    const word = match[3] ?? "";
    if (word) tokens.push({ kind: "word", value: word });
  }
  return tokens;
}

/** A standalone, unquoted `OR` (any case) is the one boolean operator. */
function isOrToken(token: QueryToken): boolean {
  return token.kind === "word" && /^or$/i.test(token.value);
}

function parseAlternative(token: QueryToken): ParsedQuery {
  return parseFlatTokens([token], token.value);
}

/**
 * One AND-set made of OR alternatives is flattened back into a single
 * ParsedQuery so display helpers (notes, highlights, snippets) still see every
 * word. Matching itself uses the per-alternative queries in `groups`.
 */
function mergeAlternatives(groups: ParsedQuery[][], input: string): ParsedQuery {
  const flat = parseFlatTokens([], input);
  for (const alt of groups.flat()) {
    for (const value of alt.terms) pushUnique(flat.terms, value);
    for (const value of alt.phrases) pushUnique(flat.phrases, value);
    for (const value of alt.quotedTerms) pushUnique(flat.quotedTerms, value);
    for (const value of alt.excludeQuotedTerms) pushUnique(flat.excludeQuotedTerms, value);
    for (const value of alt.authorTerms) pushUnique(flat.authorTerms, value);
    for (const value of alt.excludeTerms) pushUnique(flat.excludeTerms, value);
    for (const value of alt.platforms) pushUnique(flat.platforms, value);
    for (const value of alt.kinds) pushUnique(flat.kinds, value);
    for (const value of alt.tags) pushUnique(flat.tags, value);
    for (const value of alt.excludePlatforms) pushUnique(flat.excludePlatforms, value);
    for (const value of alt.excludeKinds) pushUnique(flat.excludeKinds, value);
    for (const value of alt.excludeTags) pushUnique(flat.excludeTags, value);
    if (alt.excludeMedia !== "any") flat.excludeMedia = alt.excludeMedia;
    if (alt.excludeAd) flat.excludeAd = true;
    if (alt.excludeForum) flat.excludeForum = true;
    if (alt.quotedOnly) flat.quotedOnly = true;
    if (alt.excludeQuoted) flat.excludeQuoted = true;
    if (alt.media !== "any") flat.media = alt.media;
    if (alt.ad !== "any") flat.ad = alt.ad;
    if (alt.forum !== "any") flat.forum = alt.forum;
    if (alt.savedOnly) flat.savedOnly = true;
    if (alt.taggedOnly) flat.taggedOnly = true;
    if (alt.since != null) flat.since = flat.since == null ? alt.since : Math.min(flat.since, alt.since);
    if (alt.until != null) flat.until = flat.until == null ? alt.until : Math.max(flat.until, alt.until);
    if (alt.hasOperators) flat.hasOperators = true;
    if (alt.text) flat.text = flat.text ? `${flat.text} ${alt.text}` : alt.text;
  }
  flat.text = flat.text.trim();
  flat.groups = groups;
  return flat;
}

/**
 * Parse the query language. Alongside the operators above, a standalone `OR`
 * (case-insensitive, outside quotes) chooses between the term or operator on
 * either side:
 *
 *   japan OR korea                 either word
 *   from:mira OR from:ravi         either author
 *   -has:quote platform:x from:mira OR from:ravi
 *                                  (-has:quote AND platform:x) AND
 *                                  (from:mira OR from:ravi)
 *
 * OR binds tighter than the implicit AND between whitespace-separated terms:
 * every OR-set must match, and inside an OR-set one alternative must match.
 * Operators, negations, tags, dates and quoted phrases keep their usual
 * meaning as alternatives; quote `"OR"` to search for the literal word.
 */
export function parseQuery(input: string): ParsedQuery {
  const tokens = tokenizeQuery(input);
  if (!tokens.some(isOrToken)) return parseFlatTokens(tokens, input);

  const groups: ParsedQuery[][] = [];
  let group: ParsedQuery[] = [];
  let pendingOr = false;
  const closeGroup = () => {
    if (group.length > 0) groups.push(group);
    group = [];
    pendingOr = false;
  };

  for (const token of tokens) {
    if (isOrToken(token)) {
      pendingOr = true;
      continue;
    }
    if (pendingOr && group.length > 0) {
      group.push(parseAlternative(token));
      pendingOr = false;
      continue;
    }
    // No OR before this token: it starts a new AND group.
    closeGroup();
    group.push(parseAlternative(token));
  }
  closeGroup();

  // An OR with nothing on one side (`OR`, `japan OR`) is not a choice between
  // alternatives — search it as the literal word instead, so a lone "OR"
  // cannot silently match the whole library.
  if (!groups.some((entry) => entry.length > 1)) return parseFlatTokens(tokens, input);

  return mergeAlternatives(groups, input);
}

function parseFlatTokens(tokens: QueryToken[], raw: string): ParsedQuery {
  const parsed: ParsedQuery = {
    raw,
    text: "",
    terms: [],
    phrases: [],
    quotedTerms: [],
    excludeQuotedTerms: [],
    authorTerms: [],
    excludeTerms: [],
    platforms: [],
    kinds: [],
    tags: [],
    excludePlatforms: [],
    excludeKinds: [],
    excludeTags: [],
    excludeMedia: "any",
    excludeAd: false,
    excludeForum: false,
    quotedOnly: false,
    excludeQuoted: false,
    media: "any",
    ad: "any",
    forum: "any",
    savedOnly: false,
    taggedOnly: false,
    since: null,
    until: null,
    hasOperators: false,
  };

  const freeText: string[] = [];

  for (const queryToken of tokens) {
    if (queryToken.kind === "phrase") {
      const normalized = foldForSearch(queryToken.value);
      if (normalized) pushUnique(parsed.phrases, normalized);
      continue;
    }

    let token = queryToken.value;
    if (!token) continue;

    const negative = token.startsWith("-") && token.length > 1;
    if (negative) token = token.slice(1);

    if (token.startsWith("#") && token.length > 1) {
      const tag = foldForSearch(token.slice(1));
      if (tag) pushUnique(negative ? parsed.excludeTags : parsed.tags, tag);
      parsed.hasOperators = true;
      continue;
    }

    const operator = token.match(
      /^(from|by|author|platform|on|tag|has|media|quoted|is|in|after|before|since|until):(.+)$/i,
    );
    if (operator) {
      const key = operator[1]!.toLowerCase();
      const value = operator[2]!.trim();
      parsed.hasOperators = true;
      switch (key) {
        case "from":
        case "by":
        case "author": {
          const normalized = foldForSearch(value);
          if (normalized) pushUnique(negative ? parsed.excludeTerms : parsed.authorTerms, normalized);
          break;
        }
        case "platform":
        case "on":
          for (const platform of parsePlatforms(value)) {
            pushUnique(negative ? parsed.excludePlatforms : parsed.platforms, platform);
          }
          break;
        case "tag": {
          const tag = foldForSearch(value.replace(/^#/, ""));
          if (tag) pushUnique(negative ? parsed.excludeTags : parsed.tags, tag);
          break;
        }
        case "has":
        case "media": {
          // `has:quote` shares the syntax family with the media flags.
          if (parseQuoteFlag(value) === "only") {
            if (negative) parsed.excludeQuoted = true;
            else parsed.quotedOnly = true;
            break;
          }
          const media = parseMedia(value);
          if (negative) parsed.excludeMedia = media;
          else parsed.media = media;
          break;
        }
        case "quoted": {
          for (const term of termsForChunk(value)) {
            pushUnique(negative ? parsed.excludeQuotedTerms : parsed.quotedTerms, term);
          }
          break;
        }
        case "in": {
          const forum = parseForum(value);
          if (negative && forum === "only") parsed.excludeForum = true;
          else if (negative && forum === "exclude") parsed.forum = "only";
          else if (!negative) parsed.forum = forum;
          break;
        }
        case "is": {
          const flag = value.trim().toLowerCase();
          if (["ad", "ads", "sponsored", "promoted", "廣告", "广告"].includes(flag)) {
            parsed.ad = negative ? "exclude" : "only";
          } else if (["organic", "非廣告", "非广告"].includes(flag)) {
            parsed.ad = negative ? "only" : "exclude";
          } else if (["group", "groups", "forum", "forums", "discussion", "討論區", "讨论区"].includes(flag)) {
            if (negative) parsed.excludeForum = true;
            else parsed.forum = "only";
          } else if (["saved", "bookmarked"].includes(flag)) {
            if (!negative) parsed.savedOnly = true;
          } else if (["tagged"].includes(flag)) {
            if (!negative) parsed.taggedOnly = true;
          } else if (flag === "image" || flag === "photo" || flag === "pic" || flag === "media") {
            if (negative) parsed.excludeMedia = "image";
            else parsed.media = "image";
          } else if (flag === "video") {
            if (negative) parsed.excludeMedia = "video";
            else parsed.media = "video";
          } else if (KIND_ALIASES[flag]) {
            pushUnique(negative ? parsed.excludeKinds : parsed.kinds, KIND_ALIASES[flag]!);
          }
          break;
        }
        case "after":
        case "since": {
          if (negative) break;
          const date = parseDate(value, "start");
          if (date !== null) parsed.since = date;
          break;
        }
        case "before": {
          if (negative) break;
          const date = parseDate(value, "start");
          // "before <Mon D>" excludes <Mon D> itself.
          if (date !== null) parsed.until = date - 1;
          break;
        }
        case "until": {
          if (negative) break;
          const date = parseDate(value, "end");
          if (date !== null) parsed.until = date;
          break;
        }
      }
      continue;
    }

    // A bare ISO date is a day filter: <YYYY-MM-DD>.
    const bareDate = parseDate(token, "start");
    const bareIso = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(token);
    if (bareDate !== null && bareIso) {
      parsed.since = bareDate;
      parsed.until = endOfDay(bareDate);
      parsed.hasOperators = true;
      continue;
    }

    if (negative) {
      for (const term of termsForChunk(token)) pushUnique(parsed.excludeTerms, term);
      parsed.hasOperators = true;
      continue;
    }

    freeText.push(token);
    for (const run of runs(token)) {
      for (const term of termsForChunk(run)) pushUnique(parsed.terms, term);
    }
  }

  parsed.text = freeText.join(" ").trim();
  return parsed;
}

interface Indexed {
  /** Folded caption only; source names and URLs are not caption hashtags. */
  text: string;
  body: string;
  author: string;
  tags: string;
  quotedBody: string;
  quotedAuthor: string;
  hasQuote: boolean;
}

const indexCache = new WeakMap<CapturedPost, Indexed>();

function indexed(post: CapturedPost): Indexed {
  const cached = indexCache.get(post);
  if (cached) return cached;
  const text = foldForSearch(post.text);
  const body = foldForSearch(
    [post.text, post.context.sourceName ?? "", post.context.siteName ?? "", post.url ?? "", post.shareUrl ?? ""].join("\n"),
  );
  const author = foldForSearch([post.author.name, post.author.handle ?? ""].join(" "));
  const tags = foldForSearch(post.tags.join(" "));
  const quoted = post.quoted ?? null;
  const quotedBody = quoted ? foldForSearch(quoted.text) : "";
  const quotedAuthor = quoted ? foldForSearch([quoted.author.name, quoted.author.handle ?? ""].join(" ")) : "";
  const value = { text, body, author, tags, quotedBody, quotedAuthor, hasQuote: Boolean(quoted) };
  indexCache.set(post, value);
  return value;
}

/** Characters that would make `#action` merely the prefix of a longer hashtag. */
const HASHTAG_TAIL = /[\p{L}\p{N}_]/u;

/**
 * Whether the caption itself contains `#<tag>` as a complete hashtag.
 * Both sides are folded, so case and Traditional/Simplified scripts compare
 * equal. The boundary check keeps `#action` from matching `#actionable`.
 */
function hasInlineHashtag(post: CapturedPost, tag: string): boolean {
  const text = indexed(post).text;
  const needle = `#${tag}`;
  let from = 0;
  for (;;) {
    const index = text.indexOf(needle, from);
    if (index === -1) return false;
    const next = text[index + needle.length];
    if (next === undefined || !HASHTAG_TAIL.test(next)) return true;
    from = index + 1;
  }
}

/** A parsed `tag:` / `#` term accepts either a stored tag or a caption hashtag. */
function tagQueryMatches(post: CapturedPost, tag: string): boolean {
  return post.tags.some((value) => foldForSearch(value) === tag) || hasInlineHashtag(post, tag);
}

/** Pinyin initials, cached per post like the folded index above. */
interface InitialsIndex {
  body: string[];
  author: string[];
  tags: string[];
  quoted: string[];
}

const initialsCache = new WeakMap<CapturedPost, InitialsIndex>();

function initialsFor(post: CapturedPost): InitialsIndex {
  const cached = initialsCache.get(post);
  if (cached) return cached;
  const value: InitialsIndex = {
    // Deliberately the post's own words only: a CJK source name such as 小紅書
    // would otherwise make every post from that site match "xhs".
    body: pinyinInitialsByRun(post.text),
    author: pinyinInitialsByRun([post.author.name, post.author.handle ?? ""].join(" ")),
    tags: pinyinInitialsByRun(post.tags.join("\n")),
    quoted: pinyinInitialsByRun(post.quoted ? [post.quoted.text, post.quoted.author.name].join("\n") : ""),
  };
  initialsCache.set(post, value);
  return value;
}

/**
 * A 2–12 letter Latin query can be pinyin initials (zgrm → 中國人民). The
 * initials must start at a CJK-run boundary: 人民 ("rm") does not match in the
 * middle of 中國人民 ("zgrm"), while 中國 ("zg") and the full run do.
 */
function initialsMatch(runs: string[], needle: string): boolean {
  return runs.some((run) => run.startsWith(needle));
}

/** One definition of "has an image / has a video" for filters and facets. */
export function mediaPresence(post: CapturedPost): { image: boolean; video: boolean } {
  const image = post.media.some((item) => item.kind === "image");
  const video =
    post.kind === "reel" ||
    post.kind === "video" ||
    post.media.some((item) => item.kind === "video") ||
    post.media.some((item) => item.kind === "poster");
  return { image, video };
}

function passesHardFilters(post: CapturedPost, query: PostQuery): boolean {
  if (query.platforms?.length && !query.platforms.includes(post.platform)) return false;
  if (query.kinds?.length && !query.kinds.includes(post.kind)) return false;
  if (query.authors?.length && !query.authors.includes(post.authorKey)) return false;
  if (query.savedOnly && !post.saved) return false;
  if (query.taggedOnly && post.tags.length === 0) return false;
  if (query.quotedOnly && !post.quoted) return false;
  if (query.tags?.length && !query.tags.every((tag) => post.tags.some((value) => foldForSearch(value) === tag))) {
    return false;
  }
  if (query.media === "image" && !post.media.some((item) => item.kind === "image")) return false;
  if (query.media === "video" && !post.media.some((item) => item.kind === "video" || post.kind === "reel")) return false;
  if (query.media === "none" && post.media.length > 0) return false;
  if (query.ad === "only" && !post.isAd) return false;
  if (query.ad === "exclude" && post.isAd) return false;
  if (query.forum === "only" && !post.isForum) return false;
  if (query.forum === "exclude" && post.isForum) return false;
  if (query.since != null && post.capturedAt < query.since) return false;
  if (query.until != null && post.capturedAt > query.until) return false;
  if (query.seenSince != null && postSeenAt(post) < query.seenSince) return false;
  if (query.seenUntil != null && postSeenAt(post) > query.seenUntil) return false;
  return true;
}

/** When a post should resurface: the latest sighting, never before its first capture. */
export function postSeenAt(post: Pick<CapturedPost, "capturedAt" | "lastSeenAt">): number {
  return Math.max(post.capturedAt, post.lastSeenAt ?? 0);
}

/** Combine the caller's hard filters with the positive field operators in `parsed`. */
function mergeQueryFilters(base: PostQuery, parsed: ParsedQuery): PostQuery {
  const effective: PostQuery = { ...base };
  if (parsed.platforms.length) effective.platforms = union(effective.platforms, parsed.platforms);
  if (parsed.kinds.length) effective.kinds = union(effective.kinds, parsed.kinds);
  // `parsed.tags` is not merged into the hard filter: `#japan` / `tag:japan`
  // can match either a stored tag or a hashtag in the caption. `matchFlatPost`
  // applies that per-post rule (and it also runs for OR alternatives).
  if (parsed.savedOnly) effective.savedOnly = true;
  if (parsed.taggedOnly) effective.taggedOnly = true;
  if (parsed.media !== "any") effective.media = parsed.media;
  if (parsed.ad !== "any") effective.ad = parsed.ad;
  if (parsed.forum !== "any") effective.forum = parsed.forum;
  if (parsed.since != null) effective.since = Math.max(effective.since ?? 0, parsed.since);
  if (parsed.until != null) effective.until = Math.min(effective.until ?? Number.MAX_SAFE_INTEGER, parsed.until);
  return effective;
}

/** Small typo tolerance for Latin words; CJK bigrams are already forgiving. */
function editDistanceAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let indexA = 0;
  let indexB = 0;
  let edits = 0;
  while (indexA < a.length && indexB < b.length) {
    if (a[indexA] === b[indexB]) {
      indexA += 1;
      indexB += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) indexA += 1;
    else if (a.length < b.length) indexB += 1;
    else {
      indexA += 1;
      indexB += 1;
    }
  }
  if (indexA < a.length || indexB < b.length) edits += 1;
  return edits <= 1;
}

function fuzzyMatches(post: CapturedPost, parsed: ParsedQuery): boolean {
  const { body, author, tags, quotedBody, quotedAuthor } = indexed(post);
  if (parsed.terms.length === 0 && parsed.authorTerms.length === 0) return false;

  for (const tag of parsed.tags) {
    if (!tagQueryMatches(post, tag)) return false;
  }
  for (const excluded of parsed.excludeTerms) {
    if (
      body.includes(excluded) ||
      author.includes(excluded) ||
      tags.includes(excluded) ||
      quotedBody.includes(excluded) ||
      quotedAuthor.includes(excluded)
    ) {
      return false;
    }
  }
  for (const phrase of parsed.phrases) {
    if (
      !body.includes(phrase) &&
      !author.includes(phrase) &&
      !tags.includes(phrase) &&
      !quotedBody.includes(phrase) &&
      !quotedAuthor.includes(phrase)
    ) {
      return false;
    }
  }
  for (const tag of parsed.excludeTags) {
    if (tagQueryMatches(post, tag)) return false;
  }
  if (parsed.excludeAd && post.isAd) return false;
  if (parsed.excludeForum && post.isForum) return false;
  if (parsed.excludePlatforms.includes(post.platform)) return false;
  if (parsed.excludeKinds.includes(post.kind)) return false;

  const words = body.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
  const authorWords = author.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
  const eligible = (term: string) => term.length >= 4 && !isCjk(term);
  const typo = (term: string, pool: string[]) => eligible(term) && pool.some((word) => editDistanceAtMostOne(term, word));

  let substituted = false;
  for (const term of parsed.terms) {
    if (body.includes(term) || author.includes(term) || tags.includes(term)) continue;
    if (typo(term, words) || typo(term, authorWords)) {
      substituted = true;
      continue;
    }
    return false;
  }
  for (const term of parsed.authorTerms) {
    if (author.includes(term)) continue;
    if (typo(term, authorWords)) {
      substituted = true;
      continue;
    }
    return false;
  }
  return substituted;
}

export interface MatchHit {
  /** Ranges are relative to the field's own text: post.text or the quoted text. */
  field: "author" | "text" | "tag" | "source" | "quoted";
  start: number;
  end: number;
}

export interface MatchedPost {
  post: CapturedPost;
  score: number;
  hits: MatchHit[];
}

/**
 * Flat matcher: every term/phrase/operator in one parsed query must match.
 * Positive hard filters (`platform:`, `has:image`, `after:`…) are applied by
 * `mergeQueryFilters` + `passesHardFilters` before this is called; negatives
 * are checked here.
 */
function matchFlatPost(post: CapturedPost, parsed: ParsedQuery): MatchedPost | null {
  const { body, author, tags, quotedBody, quotedAuthor, hasQuote } = indexed(post);

  if (parsed.quotedOnly && !hasQuote) return null;
  if (parsed.excludeQuoted && hasQuote) return null;
  if (parsed.excludePlatforms.includes(post.platform)) return null;
  if (parsed.excludeKinds.includes(post.kind)) return null;
  if (parsed.excludeAd && post.isAd) return null;
  if (parsed.excludeForum && post.isForum) return null;
  for (const tag of parsed.tags) {
    if (!tagQueryMatches(post, tag)) return null;
  }
  for (const tag of parsed.excludeTags) {
    if (tagQueryMatches(post, tag)) return null;
  }
  if (parsed.excludeMedia !== "any") {
    const presence = mediaPresence(post);
    if (parsed.excludeMedia === "image" && presence.image) return null;
    if (parsed.excludeMedia === "video" && presence.video) return null;
    if (parsed.excludeMedia === "none" && !presence.image && !presence.video) return null;
  }
  for (const excluded of parsed.excludeTerms) {
    if (
      body.includes(excluded) ||
      author.includes(excluded) ||
      tags.includes(excluded) ||
      quotedBody.includes(excluded) ||
      quotedAuthor.includes(excluded)
    ) {
      return null;
    }
  }
  for (const excluded of parsed.excludeQuotedTerms) {
    if (quotedBody.includes(excluded) || quotedAuthor.includes(excluded)) return null;
  }

  for (const phrase of parsed.phrases) {
    if (
      !body.includes(phrase) &&
      !author.includes(phrase) &&
      !tags.includes(phrase) &&
      !quotedBody.includes(phrase) &&
      !quotedAuthor.includes(phrase)
    ) {
      return null;
    }
  }

  // Build the (cached) pinyin index only when a term needs it.
  let initials: InitialsIndex | null = null;
  const initialsIndex = () => (initials ??= initialsFor(post));

  for (const term of parsed.terms) {
    if (body.includes(term) || author.includes(term) || tags.includes(term)) continue;
    if (quotedBody.includes(term) || quotedAuthor.includes(term)) continue;
    if (
      PINYIN_QUERY.test(term) &&
      (initialsMatch(initialsIndex().body, term) ||
        initialsMatch(initialsIndex().author, term) ||
        initialsMatch(initialsIndex().tags, term) ||
        initialsMatch(initialsIndex().quoted, term))
    ) {
      continue;
    }
    return null;
  }
  for (const term of parsed.quotedTerms) {
    if (!quotedBody.includes(term) && !quotedAuthor.includes(term)) return null;
  }
  for (const term of parsed.authorTerms) {
    if (!author.includes(term)) return null;
  }

  let score = 1;
  const hits: MatchHit[] = [];
  const quotedText = post.quoted?.text ?? "";
  const quotedAuthorName = post.quoted?.author.name ?? "";

  const addHits = (field: MatchHit["field"], source: string, needle: string, weight: number) => {
    if (!needle) return;
    const haystack = foldForSearch(source);
    const range = new Set<number>();
    let from = 0;
    for (;;) {
      const index = haystack.indexOf(needle, from);
      if (index === -1) break;
      range.add(index);
      from = index + Math.max(1, needle.length);
    }
    for (const index of range) {
      hits.push({ field, start: index, end: index + needle.length });
      score += weight;
    }
  };

  for (const term of parsed.authorTerms) {
    if (author.startsWith(term)) score += 18;
    else if (author.includes(term)) score += 10;
    addHits("author", post.author.name, term, 4);
  }

  for (const term of parsed.terms) {
    let matched = false;
    if (author.includes(term)) {
      score += 7;
      matched = true;
    }
    if (tags.includes(term)) {
      score += 5;
      matched = true;
    }
    if (body.includes(term)) {
      score += 2;
      addHits("text", post.text, term, 0.5);
      matched = true;
    }
    if (matched) continue;

    // Quoted content is context rather than the post's own words.
    if (quotedAuthor.includes(term)) {
      score += 7 * QUOTED_WEIGHT;
      matched = true;
    }
    if (quotedBody.includes(term)) {
      score += 2 * QUOTED_WEIGHT;
      addHits("quoted", quotedText, term, 0.5);
      matched = true;
    }
    if (matched) continue;

    if (PINYIN_QUERY.test(term)) {
      const pinyin = initialsIndex();
      if (initialsMatch(pinyin.body, term)) score += PINYIN_BODY_HIT;
      else if (initialsMatch(pinyin.author, term)) score += PINYIN_AUTHOR_HIT;
      else if (initialsMatch(pinyin.tags, term)) score += PINYIN_TAG_HIT;
      else if (initialsMatch(pinyin.quoted, term)) score += PINYIN_BODY_HIT * QUOTED_WEIGHT;
    }
  }

  for (const phrase of parsed.phrases) {
    let matched = false;
    if (body.includes(phrase)) {
      score += 8;
      addHits("text", post.text, phrase, 1);
      matched = true;
    }
    if (author.includes(phrase)) {
      score += 12;
      addHits("author", post.author.name, phrase, 3);
      matched = true;
    }
    if (matched) continue;
    if (quotedAuthor.includes(phrase)) {
      score += 12 * QUOTED_WEIGHT;
      addHits("quoted", quotedAuthorName, phrase, 3 * QUOTED_WEIGHT);
      matched = true;
    }
    if (quotedBody.includes(phrase)) {
      score += 8 * QUOTED_WEIGHT;
      addHits("quoted", quotedText, phrase, 1);
    }
  }

  for (const term of parsed.quotedTerms) {
    if (quotedAuthor.includes(term)) score += 4;
    if (quotedBody.includes(term)) {
      score += 3;
      addHits("quoted", quotedText, term, 0.5);
    }
  }

  for (const tag of parsed.tags) {
    const match = post.tags.find((value) => foldForSearch(value) === tag);
    if (match) {
      score += 8;
      const start = post.text.length; // tags are not part of text; UI highlights the chip
      hits.push({ field: "tag", start, end: start + match.length });
      continue;
    }
    if (hasInlineHashtag(post, tag)) {
      score += 8;
      const { folded, map } = foldWithMap(post.text);
      const needle = `#${tag}`;
      let from = 0;
      for (;;) {
        const index = folded.indexOf(needle, from);
        if (index === -1) break;
        const next = folded[index + needle.length];
        if (next === undefined || !HASHTAG_TAIL.test(next)) {
          const start = map[index] ?? post.text.length;
          const last = map[Math.min(index + needle.length - 1, map.length - 1)] ?? start;
          hits.push({ field: "text", start, end: Math.min(post.text.length, last + 1) });
        }
        from = index + 1;
      }
    }
  }

  // Quoted and pinyin weights are fractional; round so scores stay readable
  // and ordering does not depend on float error.
  return { post, score: Math.round(score * 100) / 100, hits };
}

/**
 * Match a post against AND-of-OR groups. Each group is an OR-set of
 * single-token alternatives; the post must match at least one alternative in
 * every group. `base` carries the caller's UI filters, which apply to every
 * alternative, while field operators on an alternative apply only to it
 * (so `platform:x OR platform:reddit` and `-has:quote platform:x from:a OR
 * from:b` compose as expected).
 */
function matchOrGroups(
  post: CapturedPost,
  groups: ReadonlyArray<ReadonlyArray<ParsedQuery>>,
  base: PostQuery = {},
): MatchedPost | null {
  let score = 1;
  const hits: MatchHit[] = [];
  for (const group of groups) {
    let best: MatchedPost | null = null;
    for (const alternative of group) {
      if (!passesHardFilters(post, mergeQueryFilters(base, alternative))) continue;
      const result = matchFlatPost(post, alternative);
      if (result && (!best || result.score > best.score)) best = result;
    }
    if (!best) return null;
    score += best.score - 1;
    hits.push(...best.hits);
  }
  return { post, score: Math.round(score * 100) / 100, hits };
}

/**
 * Match a post against a parsed query. Returns null when it does not match.
 * `hits` are character ranges in the original text/author/quoted text, used
 * for <mark>. OR queries are evaluated per OR-set; everything else takes the
 * flat matcher.
 */
export function matchPost(post: CapturedPost, parsed: ParsedQuery): MatchedPost | null {
  if (parsed.groups && parsed.groups.length > 0) return matchOrGroups(post, parsed.groups);
  return matchFlatPost(post, parsed);
}

function relevanceOrder(a: MatchedPost, b: MatchedPost): number {
  if (Math.abs(b.score - a.score) > 1) return b.score - a.score;
  return b.post.capturedAt - a.post.capturedAt;
}

function hasSearchText(parsed: ParsedQuery): boolean {
  return (
    parsed.terms.length > 0 ||
    parsed.phrases.length > 0 ||
    parsed.authorTerms.length > 0 ||
    parsed.quotedTerms.length > 0
  );
}

function sortMatches(matched: MatchedPost[], sort: SortKey): void {
  if (sort === "relevance") matched.sort(relevanceOrder);
  else if (sort === "seen") {
    matched.sort(
      (a, b) => postSeenAt(b.post) - postSeenAt(a.post) || b.post.capturedAt - a.post.capturedAt,
    );
  } else if (sort === "oldest") matched.sort((a, b) => a.post.capturedAt - b.post.capturedAt);
  else if (sort === "author") {
    matched.sort(
      (a, b) =>
        a.post.author.name.localeCompare(b.post.author.name) || b.post.capturedAt - a.post.capturedAt,
    );
  } else matched.sort((a, b) => b.post.capturedAt - a.post.capturedAt);
}

/**
 * OR query path: an AND of OR-sets. Each alternative is matched with its own
 * field operators, while the caller's UI filters apply to every alternative.
 */
function searchOrGroups(posts: CapturedPost[], query: PostQuery, parsed: ParsedQuery): MatchedPost[] {
  const groups = parsed.groups ?? [];
  const base: PostQuery = { ...query };
  delete base.text;
  const hasText = hasSearchText(parsed);

  const matched: MatchedPost[] = [];
  for (const post of posts) {
    const result = matchOrGroups(post, groups, base);
    if (result) matched.push(result);
  }

  // Same typo fallback as the flat path, evaluated per OR-set: at least one
  // alternative in every set must match; text alternatives tolerate one typo.
  if (matched.length === 0 && hasText) {
    for (const post of posts) {
      const ok = groups.every((group) =>
        group.some((alternative) => {
          if (!passesHardFilters(post, mergeQueryFilters(base, alternative))) return false;
          if (alternative.quotedOnly && !post.quoted) return false;
          if (alternative.excludeQuoted && post.quoted) return false;
          return hasSearchText(alternative)
            ? fuzzyMatches(post, alternative)
            : matchFlatPost(post, alternative) !== null;
        }),
      );
      if (ok) matched.push({ post, score: 1, hits: [] });
    }
  }

  sortMatches(matched, query.sort ?? (hasText ? "relevance" : "recent"));
  return matched;
}

export function searchPosts(posts: CapturedPost[], query: PostQuery = {}): MatchedPost[] {
  const parsed = parseQuery(query.text ?? "");
  if (parsed.groups && parsed.groups.length > 0) return searchOrGroups(posts, query, parsed);

  const effective = mergeQueryFilters(query, parsed);
  const hasText = hasSearchText(parsed);
  const candidates = posts.filter(
    (post) => (!parsed.quotedOnly || Boolean(post.quoted)) && passesHardFilters(post, effective),
  );

  let matched: MatchedPost[] = [];
  for (const post of candidates) {
    const result = matchPost(post, parsed);
    if (result) matched.push(result);
  }

  // Zero-result searches quietly retry with one-character typos, then with
  // every word present but a word order the user misremembered.
  if (matched.length === 0 && hasText) {
    for (const post of candidates) {
      if (fuzzyMatches(post, parsed)) {
        matched.push({ post, score: 1, hits: [] });
      }
    }
  }

  sortMatches(matched, query.sort ?? (hasText ? "relevance" : "recent"));

  return matched;
}

/** Posts-only helper for callers that only need the posts. */
export function filterPosts(posts: CapturedPost[], query: PostQuery): CapturedPost[] {
  return searchPosts(posts, query).map((entry) => entry.post);
}

function union<T>(left: T[] | undefined, right: T[]): T[] {
  return Array.from(new Set([...(left ?? []), ...right]));
}

export interface AuthorFacet {
  key: string;
  name: string;
  handle?: string;
  avatar?: string;
  count: number;
  platforms: Platform[];
}

export interface Facets {
  platforms: Array<{ platform: Platform; count: number }>;
  authors: AuthorFacet[];
  tags: Array<{ tag: string; count: number }>;
  media: { image: number; video: number; none: number };
  ads: number;
  forums: number;
}

export function collectFacets(posts: CapturedPost[]): Facets {
  const platforms = new Map<Platform, number>();
  const authors = new Map<string, AuthorFacet>();
  const tags = new Map<string, number>();
  const media = { image: 0, video: 0, none: 0 };
  let ads = 0;
  let forums = 0;

  for (const post of posts) {
    platforms.set(post.platform, (platforms.get(post.platform) ?? 0) + 1);
    if (post.isAd) ads += 1;
    if (post.isForum) forums += 1;

    const presence = mediaPresence(post);
    if (presence.video) media.video += 1;
    else if (presence.image) media.image += 1;
    else media.none += 1;

    const key = post.authorKey || normalizeForSearch(post.author.name);
    const existing = authors.get(key);
    if (existing) {
      existing.count += 1;
      if (!existing.platforms.includes(post.platform)) existing.platforms.push(post.platform);
      if (!existing.avatar && post.author.avatar) existing.avatar = post.author.avatar;
    } else {
      authors.set(key, {
        key,
        name: post.author.name,
        handle: post.author.handle,
        avatar: post.author.avatar,
        count: 1,
        platforms: [post.platform],
      });
    }

    for (const tag of post.tags) {
      tags.set(tag, (tags.get(tag) ?? 0) + 1);
    }
  }

  return {
    platforms: Array.from(platforms.entries())
      .map(([platform, count]) => ({ platform, count }))
      .sort((a, b) => b.count - a.count),
    authors: Array.from(authors.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    tags: Array.from(tags.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    media,
    ads,
    forums,
  };
}

/** Keep the old API used by the sidebar. */
export function collectTags(posts: CapturedPost[]): Array<{ tag: string; count: number }> {
  return collectFacets(posts).tags;
}

export interface DayGroup {
  day: string;
  label: string;
  timestamp: number;
  posts: CapturedPost[];
}

export function dayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function dayLabel(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  const today = new Date(now);
  const diff = Math.round((startOfDay(today.getTime()) - startOfDay(date.getTime())) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  const sameYear = date.getFullYear() === today.getFullYear();
  return date.toLocaleDateString(getLocale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
  });
}

export function groupByDay(posts: CapturedPost[], now = Date.now()): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  for (const post of posts) {
    const key = dayKey(post.capturedAt);
    const existing = groups.get(key);
    if (existing) existing.posts.push(post);
    else {
      groups.set(key, {
        day: key,
        label: dayLabel(post.capturedAt, now),
        timestamp: startOfDay(post.capturedAt),
        posts: [post],
      });
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Group consecutive posts by local day without changing their order. Unlike
 * `groupByDay`, this can yield the same day more than once when the caller's
 * ordering has another primary key (for example author) and returns to a day.
 * Every consumed layout uses this so it shows the same post order.
 */
export function groupByDayInOrder(
  posts: readonly CapturedPost[],
  now = Date.now(),
  timeOf: (post: CapturedPost) => number = (post) => post.capturedAt,
): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const post of posts) {
    const at = timeOf(post);
    const key = dayKey(at);
    const last = groups[groups.length - 1];
    const group =
      last && last.day === key
        ? last
        : {
            day: key,
            label: dayLabel(at, now),
            timestamp: startOfDay(at),
            posts: [],
          };
    if (group !== last) groups.push(group);
    group.posts.push(post);
  }
  return groups;
}

/** Last N days for the activity rail; oldest first. */
export function activityBuckets(
  posts: CapturedPost[],
  days = 84,
  now = Date.now(),
  timeOf: (post: CapturedPost) => number = (post) => post.capturedAt,
): DayCount[] {
  const end = startOfDay(now);
  const buckets: DayCount[] = [];
  const counts = new Map<string, number>();
  for (const post of posts) {
    const key = dayKey(timeOf(post));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(end);
    date.setDate(date.getDate() - offset);
    const key = dayKey(date.getTime());
    buckets.push({ day: key, count: counts.get(key) ?? 0 });
  }
  return buckets;
}

/**
 * Character ranges for <mark>, computed on the original string. Lowercasing
 * can change length in rare cases, so ranges are clamped and merged.
 */
export function highlightRanges(text: string, parsed: ParsedQuery): Array<[number, number]> {
  if (!text) return [];
  const { folded: haystack, map } = foldWithMap(text);
  const needles = [...parsed.phrases, ...parsed.terms, ...parsed.authorTerms]
    .filter((needle) => needle.length > 0)
    .sort((a, b) => b.length - a.length);

  const ranges: Array<[number, number]> = [];
  for (const needle of needles.slice(0, 24)) {
    let from = 0;
    for (;;) {
      const index = haystack.indexOf(needle, from);
      if (index === -1) break;
      const start = map[index] ?? text.length;
      const end = map[Math.min(index + needle.length - 1, map.length - 1)] ?? start;
      ranges.push([start, Math.min(text.length, end + 1)]);
      from = index + Math.max(1, needle.length);
      if (ranges.length > 120) break;
    }
  }

  // A `#tag` query should mark the hashtag in the caption, but not the prefix
  // of a longer hashtag such as `#actionable`.
  for (const tag of parsed.tags) {
    const needle = `#${tag}`;
    let from = 0;
    for (;;) {
      const index = haystack.indexOf(needle, from);
      if (index === -1) break;
      const next = haystack[index + needle.length];
      if (next === undefined || !HASHTAG_TAIL.test(next)) {
        const start = map[index] ?? text.length;
        const end = map[Math.min(index + needle.length - 1, map.length - 1)] ?? start;
        ranges.push([start, Math.min(text.length, end + 1)]);
        if (ranges.length > 120) break;
      }
      from = index + Math.max(1, needle.length);
    }
  }

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

function snippetFromNeedles(text: string, needles: string[], maxChars: number): string {
  if (!text) return "";
  const { folded: haystack, map } = foldWithMap(text);
  let first = -1;
  for (const needle of needles) {
    const index = haystack.indexOf(needle);
    if (index !== -1 && (first === -1 || index < first)) first = index;
  }
  if (first < 0 || text.length <= maxChars) return text;
  const start = Math.max(0, (map[first] ?? 0) - 48);
  const end = Math.min(text.length, start + maxChars);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

function searchNeedles(terms: string[]): string[] {
  return [...terms].filter(Boolean).sort((a, b) => b.length - a.length);
}

/** Trim a caption to a window around the first match, for search results. */
export function snippetAround(text: string, parsed: ParsedQuery, maxChars = 240): string {
  return snippetFromNeedles(text, searchNeedles([...parsed.phrases, ...parsed.terms]), maxChars);
}

/**
 * Snippet from the quoted block, wrapped in 「」 so a result row can label it.
 * Returns null when the post has no quoted text.
 */
export function quotedSnippet(post: CapturedPost, parsed: ParsedQuery, maxChars = 240): string | null {
  const text = post.quoted?.text ?? "";
  if (!text.trim()) return null;
  const needles = searchNeedles([...parsed.quotedTerms, ...parsed.phrases, ...parsed.terms]);
  if (needles.length === 0) return null;
  // Only worth showing when the query actually hit the quoted words. A post
  // matched through its own text or pinyin initials keeps its normal snippet.
  const folded = foldWithMap(text).folded;
  if (!needles.some((needle) => folded.includes(needle))) return null;
  const snippet = snippetFromNeedles(text, needles, maxChars);
  const capped = snippet.length > maxChars ? `${snippet.slice(0, maxChars).trim()}…` : snippet;
  return `「${capped}」`;
}

/** Split text into plain and matched segments for rendering. */
export function highlightSegments(text: string, parsed: ParsedQuery): Array<{ text: string; match: boolean }> {
  const ranges = highlightRanges(text, parsed);
  if (ranges.length === 0) return [{ text, match: false }];
  const segments: Array<{ text: string; match: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}

/** Quick "did the archive ever see this?" counts for the empty state. */
export function countByPlatform(posts: CapturedPost[]): Array<{ platform: Platform; count: number }> {
  const counts = new Map<Platform, number>();
  for (const post of posts) counts.set(post.platform, (counts.get(post.platform) ?? 0) + 1);
  return Array.from(counts.entries()).map(([platform, count]) => ({ platform, count }));
}

export const SEARCH_EXAMPLES = [
  "from:mira",
  "japan OR korea",
  "has:image",
  "has:quote",
  "quoted:museum",
  "is:ad",
  "in:group",
  "tag:japan",
  "platform:x",
  "after:2026-12-01",
] as const;
