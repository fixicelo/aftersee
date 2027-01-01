import { extractXCard } from "./card";
import { xHistoryLikesSelected, xPath } from "./path";
import type { XPage } from "./types";

/**
 * x.likes — posts the user liked, served from the History hub's Likes tab
 * (`/i/history/likes`, or `/i/history` while that tab is selected). The
 * alternate `/i/likes` link still resolves. Shares the "saved" surface with
 * bookmarks; its page type is its own contract row.
 */
export const xLikesPage: XPage = {
  id: "x.likes",
  type: "likes",
  surface: "saved",
  matches: (url, root) => {
    const path = xPath(url);
    if (path === "/i/likes" || path.startsWith("/i/likes/")) return true;
    if (path === "/i/history/likes" || path.startsWith("/i/history/likes/")) return true;
    return path === "/i/history" && xHistoryLikesSelected(root);
  },
  extract: extractLikeCard,
};

export function extractLikeCard(element: HTMLElement) {
  return extractXCard(element, { surface: "saved" });
}
