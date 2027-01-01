import { extractXCard } from "./card";
import { xPath } from "./path";
import type { XPage } from "./types";

/** x.home-feed — the signed-in home timeline ("/home" and the site root). */
export const xHomeFeedPage: XPage = {
  id: "x.home-feed",
  type: "home-feed",
  surface: "home",
  matches: (url) => {
    const path = xPath(url);
    return path === "/home" || path === "/";
  },
  extract: extractHomeFeedCard,
};

export function extractHomeFeedCard(element: HTMLElement) {
  return extractXCard(element, { surface: "home" });
}
