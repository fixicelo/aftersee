import { extractXCard } from "./card";
import { xHistoryLikesSelected, xPath } from "./path";
import type { XPage } from "./types";

/**
 * x.bookmarks — posts the user bookmarked. current-year X serves the list from the
 * History hub's default tab (`/i/history`; the alternate `/i/bookmarks` link
 * still resolves). The hub's Likes tab is `/i/history/likes` and belongs to
 * x.likes, so on the shared hub URL the selected tab's href decides the list.
 */
export const xBookmarksPage: XPage = {
  id: "x.bookmarks",
  type: "bookmarks",
  surface: "saved",
  matches: (url, root) => {
    const path = xPath(url);
    if (path === "/i/bookmarks" || path.startsWith("/i/bookmarks/")) return true;
    return path === "/i/history" && !xHistoryLikesSelected(root);
  },
  extract: extractBookmarkCard,
};

export function extractBookmarkCard(element: HTMLElement) {
  return extractXCard(element, { surface: "saved" });
}
