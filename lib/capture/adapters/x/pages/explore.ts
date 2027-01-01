import { extractXCard } from "./card";
import { xPath } from "./path";
import type { XPage } from "./types";

/** x.explore — /explore and its tabs (e.g. /explore/tabs/for-you). */
export const xExplorePage: XPage = {
  id: "x.explore",
  type: "explore",
  surface: "explore",
  matches: (url) => {
    const path = xPath(url);
    return path === "/explore" || path.startsWith("/explore/");
  },
  extract: extractExploreCard,
};

export function extractExploreCard(element: HTMLElement) {
  return extractXCard(element, { surface: "explore" });
}
