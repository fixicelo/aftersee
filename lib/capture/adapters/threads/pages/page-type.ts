/**
 * The six Threads page types the surface contract claims to read. Each type
 * has its own extractor module in this directory and its own test file.
 */
export type ThreadsPageType = "home" | "profile" | "post" | "t-post" | "search" | "saved";

/**
 * The page URL, its contract page type and the PostContext surface it feeds.
 * One literal member per page type keeps a `switch (page.type)` narrowed enough
 * to pass the matching page extractor without a cast.
 */
export type ThreadsPage =
  | { type: "home"; surface: "home"; url: URL }
  | { type: "profile"; surface: "profile"; url: URL }
  | { type: "post"; surface: "post"; url: URL }
  | { type: "t-post"; surface: "post"; url: URL }
  | { type: "search"; surface: "search"; url: URL }
  | { type: "saved"; surface: "saved"; url: URL }
  | { type: null; surface: "unknown"; url: URL };

export type ThreadsPageOf<T extends ThreadsPageType> = Extract<ThreadsPage, { type: T }>;

/**
 * Classifies the current Threads route. This is the single source of truth for
 * both `threadsAdapter.surface()` and the extractor dispatch, so a contract page
 * type cannot be routed to a different extractor than the one named for it.
 *
 * Query strings are ignored on purpose: /search?q=… is the query of the search
 * page, not a different route.
 */
export function threadsPageOf(url: URL): ThreadsPage {
  const path = url.pathname;
  if (path.startsWith("/search")) return { type: "search", surface: "search", url };
  if (path.startsWith("/saved")) return { type: "saved", surface: "saved", url };
  if (/^\/t\//.test(path)) return { type: "t-post", surface: "post", url };
  if (/^\/@[^/]+\/post\//.test(path)) return { type: "post", surface: "post", url };
  if (/^\/@[^/]+\/?$/.test(path)) return { type: "profile", surface: "profile", url };
  if (path === "/") return { type: "home", surface: "home", url };
  return { type: null, surface: "unknown", url };
}
