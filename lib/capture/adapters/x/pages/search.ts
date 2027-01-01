import { extractXCard } from "./card";
import { xPath } from "./path";
import type { XPage } from "./types";

/** x.search — /search?q=... and its tabs (/search?q=...&f=live). */
export const xSearchPage: XPage = {
  id: "x.search",
  type: "search",
  surface: "search",
  matches: (url) => {
    const path = xPath(url);
    return path === "/search" || path.startsWith("/search/");
  },
  extract: extractSearchCard,
};

export function extractSearchCard(element: HTMLElement) {
  return extractXCard(element, { surface: "search" });
}
