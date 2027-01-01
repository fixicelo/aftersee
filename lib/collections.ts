import type { Collection, Platform, PostKind, SavedSearch, SavedSearchFilters } from "./types";

export const MAX_COLLECTIONS = 500;
export const MAX_COLLECTION_NAME = 80;
export const MAX_COLLECTION_DESCRIPTION = 500;
export const MAX_COLLECTION_POSTS = 10_000;
export const MAX_SAVED_SEARCHES = 100;
export const MAX_SEARCH_NAME = 80;
/**
 * Reserved collection that mirrors the per-post `saved` flag. The two are two
 * views of one set: a post in this collection is saved, and a saved post is a
 * member. Every mutation that changes one side must change the other.
 */
export const DEFAULT_COLLECTION_ID = "collection:default";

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
const KINDS: Array<PostKind | "all"> = [
  "all",
  "post",
  "article",
  "reel",
  "video",
  "photo",
  "story",
  "thread",
  "note",
  "unknown",
];
const SORTS: SavedSearchFilters["sort"][] = ["recent", "seen", "oldest", "author", "relevance"];
const MEDIA: SavedSearchFilters["media"][] = ["any", "image", "video", "none"];
const AD: SavedSearchFilters["ad"][] = ["any", "only", "exclude"];
const FORUM: SavedSearchFilters["forum"][] = ["any", "only", "exclude"];

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pick<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === "string" && (allowed as string[]).includes(value) ? (value as T) : fallback;
}

function cleanString(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function makeCollectionId(name: string): string {
  const slug = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "collection"}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeCollection(value: unknown): Collection | null {
  const record = recordOf(value);
  if (!record) return null;
  const name = cleanString(record.name, MAX_COLLECTION_NAME);
  if (!name) return null;
  const postIds = Array.isArray(record.postIds)
    ? Array.from(
        new Set(
          record.postIds
            .filter((id): id is string => typeof id === "string" && id.includes(":"))
            .map((id) => id.slice(0, 256)),
        ),
      ).slice(0, MAX_COLLECTION_POSTS)
    : [];
  const createdAt = typeof record.createdAt === "number" && record.createdAt > 0 ? record.createdAt : Date.now();
  return {
    id: cleanString(record.id, 120) || makeCollectionId(name),
    name,
    description: cleanString(record.description, MAX_COLLECTION_DESCRIPTION) || undefined,
    postIds,
    createdAt,
    updatedAt: typeof record.updatedAt === "number" && record.updatedAt > 0 ? record.updatedAt : createdAt,
  };
}

export const DEFAULT_SEARCH_FILTERS: SavedSearchFilters = {
  platform: [],
  author: [],
  kind: "all",
  media: "any",
  ad: "any",
  forum: "any",
  savedOnly: false,
  tag: null,
  since: null,
  sort: "recent",
  quotedOnly: false,
  taggedOnly: false,
  dateFrom: null,
  dateTo: null,
  quoteFilterIds: null,
};

export function normalizeSearchFilters(value: unknown): SavedSearchFilters {
  const record = recordOf(value);
  if (!record) return { ...DEFAULT_SEARCH_FILTERS };
  const platforms = Array.isArray(record.platform)
    ? Array.from(new Set(record.platform.filter((p): p is Platform => PLATFORMS.includes(p as Platform)))).slice(0, 14)
    : [];
  const authors = Array.isArray(record.author)
    ? record.author
        .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
        .map((a) => a.trim().slice(0, 200))
        .slice(0, 20)
    : [];
  const since = typeof record.since === "number" && Number.isFinite(record.since) && record.since > 0 ? record.since : null;
  const dayKey = (value: unknown): string | null =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  const quoteFilterIds = Array.isArray(record.quoteFilterIds)
    ? Array.from(
        new Set(
          record.quoteFilterIds
            .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
            .map((id) => id.trim()),
        ),
      ).slice(0, 200)
    : null;
  return {
    platform: platforms,
    author: authors,
    kind: pick(record.kind, KINDS, "all"),
    media: pick(record.media, MEDIA, "any"),
    ad: pick(record.ad, AD, "any"),
    forum: pick(record.forum, FORUM, "any"),
    savedOnly: record.savedOnly === true,
    tag: cleanString(record.tag, 32) || null,
    since,
    sort: pick(record.sort, SORTS, "recent"),
    quotedOnly: record.quotedOnly === true,
    taggedOnly: record.taggedOnly === true,
    dateFrom: dayKey(record.dateFrom),
    dateTo: dayKey(record.dateTo),
    quoteFilterIds: quoteFilterIds && quoteFilterIds.length > 0 ? quoteFilterIds : null,
  };
}

export function normalizeSavedSearch(value: unknown): SavedSearch | null {
  const record = recordOf(value);
  if (!record) return null;
  const name = cleanString(record.name, MAX_SEARCH_NAME);
  if (!name) return null;
  const createdAt = typeof record.createdAt === "number" && record.createdAt > 0 ? record.createdAt : Date.now();
  return {
    id: cleanString(record.id, 120) || `search-${Math.random().toString(36).slice(2, 8)}`,
    name,
    text: typeof record.text === "string" ? record.text.slice(0, 300) : "",
    filters: normalizeSearchFilters(record.filters),
    createdAt,
    updatedAt: typeof record.updatedAt === "number" && record.updatedAt > 0 ? record.updatedAt : createdAt,
  };
}

/** True when the saved search carries no condition at all. */
export function isEmptySearch(search: Pick<SavedSearch, "text" | "filters">): boolean {
  const f = search.filters;
  return (
    !search.text.trim() &&
    f.platform.length === 0 &&
    f.author.length === 0 &&
    f.kind === "all" &&
    f.media === "any" &&
    f.ad === "any" &&
    f.forum === "any" &&
    !f.savedOnly &&
    !f.tag &&
    !f.since &&
    !f.quotedOnly &&
    !f.taggedOnly &&
    !f.dateFrom &&
    !f.dateTo &&
    !(f.quoteFilterIds?.length)
  );
}
