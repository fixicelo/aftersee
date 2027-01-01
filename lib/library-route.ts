/**
 * The library's address-bar model.
 *
 * Chrome extensions serve a fixed HTML entrypoint, so library routes live in
 * the URL fragment:
 *
 *   library.html#/timeline     Expanded — full posts stacked
 *   library.html#/compact      List — compact rows
 *   library.html#/gallery      Card — media grid
 *   library.html#/people       the author-page directory
 *   library.html#/digest       the digest page
 *
 * Filters travel as query parameters after the path, so a URL is a complete,
 * shareable description of what the library is showing.
 *
 * This module is pure (no DOM, no history access), so every route can be
 * parsed and rendered without a browser.
 */
import { PLATFORMS } from "./platforms";
import type { Platform, PostKind } from "./types";
import type { AdFilter, ForumFilter, MediaFilter, SortKey } from "./search";

export type LibraryView = "timeline" | "compact" | "gallery" | "profiles";
/** The three arrangement choices shared by posts and the People directory. */
export type LibraryLayout = Exclude<LibraryView, "profiles">;
export const DEFAULT_LIBRARY_VIEW: LibraryView = "gallery";

/** Number keys 1–3 choose the same three arrangements for posts and People. */
export function layoutFromShortcutKey(key: string): LibraryLayout | null {
  if (key === "1") return "compact";
  if (key === "2") return "timeline";
  if (key === "3") return "gallery";
  return null;
}

export type LibraryRoute = "library" | "digest";
export type LibraryCollectionOrder = "newest" | "collection";

/** Everything about the library's current view that belongs in its URL. */
export interface LibraryLocationState {
  view: LibraryView;
  route: LibraryRoute;
  query: string;
  day: string | null;
  since: number | null;
  postId: string | null;
  collectionId: string | null;
  savedOnly: boolean;
  platform: Platform[];
  author: string[];
  kind: PostKind | "all";
  media: MediaFilter;
  ad: AdFilter;
  forum: ForumFilter;
  tag: string | null;
  quotedOnly: boolean;
  taggedOnly: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  sort: SortKey;
  quoteFilterIds: string[] | null;
  collectionOrder: LibraryCollectionOrder;
}

export interface ParsedLibraryLocation {
  state: LibraryLocationState;
  /**
   * The URL pinned an explicit sort. The query-driven "search defaults to
   * relevance" switch must not overwrite it on first load.
   */
  explicitSort: boolean;
}

const VIEW_TO_SEGMENT: Record<LibraryView, string> = {
  timeline: "timeline",
  compact: "compact",
  gallery: "gallery",
  profiles: "people",
};

const SEGMENT_TO_VIEW: Record<string, LibraryView> = {
  timeline: "timeline",
  compact: "compact",
  gallery: "gallery",
  people: "profiles",
};

const POST_KINDS: readonly PostKind[] = [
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
const SORT_KEYS: readonly SortKey[] = ["recent", "seen", "oldest", "author", "relevance"];
const MEDIA_FILTERS: readonly MediaFilter[] = ["any", "image", "video", "none"];
const AD_FILTERS: readonly AdFilter[] = ["any", "only", "exclude"];
const FORUM_FILTERS: readonly ForumFilter[] = ["any", "only", "exclude"];
const COLLECTION_ORDERS: readonly LibraryCollectionOrder[] = ["newest", "collection"];

/** The state a bare library.html starts from (before reading localStorage). */
export function createLibraryLocation(view: LibraryView = DEFAULT_LIBRARY_VIEW): LibraryLocationState {
  return {
    view,
    route: "library",
    query: "",
    day: null,
    since: null,
    postId: null,
    collectionId: null,
    savedOnly: false,
    platform: [],
    author: [],
    kind: "all",
    media: "any",
    ad: "any",
    forum: "any",
    tag: null,
    quotedOnly: false,
    taggedOnly: false,
    dateFrom: null,
    dateTo: null,
    sort: "seen",
    quoteFilterIds: null,
    collectionOrder: "newest",
  };
}

function isPlatform(value: string): value is Platform {
  return Object.prototype.hasOwnProperty.call(PLATFORMS, value);
}

function isDateKey(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year!, month! - 1, day!);
  return date.getFullYear() === year && date.getMonth() === month! - 1 && date.getDate() === day;
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  if (value === null) return null;
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function flag(params: URLSearchParams, key: string): boolean {
  const value = params.get(key);
  return value === "1" || value === "true";
}

function values(params: URLSearchParams, key: string): string[] {
  const entries = params.getAll(key).map((value) => value.trim());
  return [...new Set(entries.filter((value) => value.length > 0))];
}

/** The normalized first segment of a hash path (`/people/` → `people`). */
function pathSegment(path: string): string {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    /* keep the raw path and let it fail the lookup */
  }
  return decoded.replace(/^\/+|\/+$/g, "").toLowerCase();
}

/** Parses a hash location into the library state. */
export function parseLibraryLocation(
  hash: string,
  options: { fallbackView?: LibraryView } = {},
): ParsedLibraryLocation {
  const state = createLibraryLocation(options.fallbackView ?? DEFAULT_LIBRARY_VIEW);
  const hashBody = hash.startsWith("#") ? hash.slice(1) : hash;
  const queryIndex = hashBody.indexOf("?");
  const path = queryIndex === -1 ? hashBody : hashBody.slice(0, queryIndex);
  const hashParams = new URLSearchParams(queryIndex === -1 ? "" : hashBody.slice(queryIndex + 1));

  const segment = pathSegment(path);
  if (segment === "digest") {
    state.route = "digest";
  } else {
    const pathView = SEGMENT_TO_VIEW[segment] ?? null;
    if (pathView) {
      state.view = pathView;
    }
  }
  const params = hashParams;

  state.query = params.get("q") ?? "";

  // A specific day supersedes the "since your last visit" window.
  const day = isDateKey(params.get("day")) ? params.get("day") : null;
  state.day = day;
  if (!day && params.has("since")) {
    const since = Number(params.get("since"));
    if (Number.isFinite(since) && since > 0) state.since = Math.floor(since);
  }

  state.postId = params.get("post") || null;
  state.collectionId = params.get("collection") || null;
  state.savedOnly = flag(params, "saved");
  state.platform = values(params, "platform")
    .flatMap((value) => value.split(","))
    .filter(isPlatform);
  state.platform = [...new Set(state.platform)];
  state.author = values(params, "author");
  state.kind = oneOf(params.get("kind"), POST_KINDS) ?? "all";
  state.media = oneOf(params.get("media"), MEDIA_FILTERS) ?? "any";
  state.ad = oneOf(params.get("ad"), AD_FILTERS) ?? "any";
  state.forum = oneOf(params.get("forum"), FORUM_FILTERS) ?? "any";
  state.tag = params.get("tag") || null;
  state.quotedOnly = flag(params, "quoted");
  state.taggedOnly = flag(params, "tagged");
  state.dateFrom = isDateKey(params.get("from")) ? params.get("from") : null;
  state.dateTo = isDateKey(params.get("to")) ? params.get("to") : null;
  const quote = values(params, "quote");
  state.quoteFilterIds = quote.length > 0 ? quote : null;
  state.collectionOrder = oneOf(params.get("order"), COLLECTION_ORDERS) ?? "newest";

  // Searching defaults to relevance, browsing to the posts most recently
  // seen again. An explicit sort in the URL is kept as-is and reported back.
  const sort = oneOf(params.get("sort"), SORT_KEYS);
  const explicitSort = sort !== null;
  state.sort = sort ?? (state.query.trim().length > 0 ? "relevance" : "seen");

  return { state, explicitSort };
}

/**
 * Serializes the library state into its canonical fragment
 * (e.g. `#/gallery?platform=reddit&sort=oldest`). Default values are omitted.
 */
export function serializeLibraryLocation(state: LibraryLocationState): string {
  const params = new URLSearchParams();

  if (state.query) params.set("q", state.query);
  for (const platform of state.platform) params.append("platform", platform);
  for (const author of state.author) params.append("author", author);
  if (state.kind !== "all") params.set("kind", state.kind);
  if (state.media !== "any") params.set("media", state.media);
  if (state.ad !== "any") params.set("ad", state.ad);
  if (state.forum !== "any") params.set("forum", state.forum);
  if (state.tag !== null) params.set("tag", state.tag);
  if (state.savedOnly) params.set("saved", "1");
  if (state.quotedOnly) params.set("quoted", "1");
  if (state.taggedOnly) params.set("tagged", "1");
  if (state.dateFrom) params.set("from", state.dateFrom);
  if (state.dateTo) params.set("to", state.dateTo);
  if (state.day) params.set("day", state.day);
  if (state.since !== null) params.set("since", String(state.since));
  const impliedSort = state.query.trim().length > 0 ? "relevance" : "seen";
  if (state.sort !== impliedSort) params.set("sort", state.sort);
  if (state.quoteFilterIds) for (const id of state.quoteFilterIds) params.append("quote", id);
  if (state.collectionId) params.set("collection", state.collectionId);
  if (state.collectionOrder !== "newest") params.set("order", state.collectionOrder);
  if (state.postId) params.set("post", state.postId);

  const path = state.route === "digest" ? "digest" : VIEW_TO_SEGMENT[state.view];
  const query = params.toString();
  return `#/${path}${query ? `?${query}` : ""}`;
}

export interface LibraryLinkParams {
  postId?: string;
  since?: number;
  query?: string;
  savedOnly?: boolean;
  view?: LibraryView;
  route?: LibraryRoute;
}

/** The friendly hash for deep links opened from the popup or background. */
export function libraryHashFor(params: LibraryLinkParams = {}): string {
  const state = createLibraryLocation(params.view ?? DEFAULT_LIBRARY_VIEW);
  if (params.route === "digest") state.route = "digest";
  state.postId = params.postId ?? null;
  state.since = params.since !== undefined && params.since > 0 ? Math.floor(params.since) : null;
  const query = params.query?.trim() ?? "";
  if (query) {
    state.query = query;
    // A text query browses by relevance — that is what serializeLibraryLocation
    // implies for queries, so no explicit sort= is added.
    state.sort = "relevance";
  }
  if (params.savedOnly) state.savedOnly = true;
  return serializeLibraryLocation(state);
}

/**
 * The parts of the state that deserve their own history entry. Filter edits
 * replace the current entry; moving to another view, day, collection or post
 * pushes a new one so Back retraces the user's steps.
 */
export function libraryNavigationSignature(state: LibraryLocationState): string {
  return JSON.stringify([state.route, state.view, state.postId, state.collectionId, state.day, state.savedOnly]);
}
