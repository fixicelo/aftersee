/**
 * The six Reddit page types the surface contract claims to read. Each type has
 * its own extractor module in this directory and its own test file under
 */
export type RedditPageType = "home" | "subreddit" | "post" | "profile" | "search" | "saved";

/**
 * The page URL, its contract page type and the PostContext surface it feeds.
 * One literal member per page type keeps a `switch (page.type)` narrowed enough
 * to pass the matching page extractor without a cast.
 */
export type RedditPage =
  | { type: "home"; surface: "home"; url: URL }
  | { type: "subreddit"; surface: "forum"; url: URL }
  | { type: "post"; surface: "post"; url: URL }
  | { type: "profile"; surface: "profile"; url: URL }
  | { type: "search"; surface: "search"; url: URL }
  | { type: "saved"; surface: "saved"; url: URL }
  | { type: null; surface: "unknown"; url: URL };

export type RedditPageOf<T extends RedditPageType> = Extract<RedditPage, { type: T }>;

/**
 * Classifies the current Reddit route. This is the single source of truth for
 * both `redditAdapter.surface()` and the extractor dispatch, so a contract page
 * type cannot be routed to a different extractor than the one named for it.
 *
 * Query strings are ignored on purpose: `/search/?q=…` is the query of the
 * search page, not a different route.
 */
export function redditPageOf(url: URL): RedditPage {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  // A post permalink always lives under /comments/<id>/, including the
  // /user/<name>/comments/<id>/ shape Reddit uses for profile posts.
  if (/\/comments\/[a-z0-9]+/i.test(path)) return { type: "post", surface: "post", url };
  // A subreddit's own feed is `/r/<name>/` (one segment only). Deeper /r/
  // routes fall through to the generic home bucket, as they always have.
  if (/^\/r\/[^/]+$/i.test(path)) return { type: "subreddit", surface: "forum", url };
  // Saved is checked before the profile rule: Reddit's own saved link can be
  // `/user/me/saved/` (and the profile tab `/user/<name>/saved/`), which the
  // broader `/user/<name>` profile branch used to swallow.
  if (path.startsWith("/saved") || /^\/(?:user|u)\/[^/]+\/saved(?:\/|$)/i.test(path)) {
    return { type: "saved", surface: "saved", url };
  }
  if (/^\/(?:user|u)\/[^/]+/.test(path)) return { type: "profile", surface: "profile", url };
  if (path.startsWith("/search")) return { type: "search", surface: "search", url };
  if (path === "/" || path.startsWith("/r/")) return { type: "home", surface: "home", url };
  return { type: null, surface: "unknown", url };
}
