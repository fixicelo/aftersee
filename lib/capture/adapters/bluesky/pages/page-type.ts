import type { BlueskyPageType } from "./types";

/**
 * The Bluesky page type for a URL, decided by pathname shape only.
 * Unknown routes keep Bluesky's original fallback: "home".
 */
export function blueskyPageTypeOf(url: URL): BlueskyPageType {
  const path = url.pathname;
  if (/\/post\//.test(path)) return "post";
  if (/^\/profile\/[^/]+/.test(path)) return "profile";
  if (path.startsWith("/search")) return "search";
  return "home";
}
