import type { Surface } from "../../../../types";
import type { XiaohongshuPageType } from "./types";

/**
 * The Xiaohongshu page type for a URL, decided by pathname shape only.
 *
 * `note` and `discovery-item` are the two note permalink shapes: both carry
 * surface "post", but they are separate contract rows and route to separate
 * extractors. Routes outside the contract return null.
 */
export function xiaohongshuPageTypeForUrl(url: URL): XiaohongshuPageType | null {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path.startsWith("/search_result")) return "search";
  // The bare explore route is the home feed; a note lives under /explore/<id>.
  if (path === "/explore" || path === "/") return "home";
  if (path.startsWith("/explore/")) return "note";
  if (path.startsWith("/discovery/item/")) return "discovery-item";
  if (path.startsWith("/user/profile")) return "profile";
  if (path === "/red_video") return "red-video";
  if (path.startsWith("/red_video/")) return "red-video-note";
  if (path === "/livelist") return "live-list";
  if (path.startsWith("/livestream/")) return "livestream";
  return null;
}

/**
 * What PostContext.surface records for a Xiaohongshu URL. This mirrors the
 * historical classification in cards.ts's surfaceOf: the two note permalink
 * shapes share "post", every other route the contract does not claim is
 * "unknown".
 */
export function xiaohongshuSurfaceForUrl(url: URL): Surface {
  switch (xiaohongshuPageTypeForUrl(url)) {
    case "home":
      return "home";
    case "search":
      return "search";
    case "note":
    case "discovery-item":
      return "post";
    case "profile":
      return "profile";
    case "red-video":
      return "reels";
    case "red-video-note":
      return "post";
    case "live-list":
      return "explore";
    case "livestream":
      return "post";
    default:
      return "unknown";
  }
}
