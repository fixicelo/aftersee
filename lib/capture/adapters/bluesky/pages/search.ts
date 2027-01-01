import { extractBlueskyCard } from "./card";
import { blueskyPageTypeOf } from "./page-type";
import type { BlueskyPage } from "./types";

/** bluesky.search — search results (`/search?q=…`). */
export const blueskySearchPage: BlueskyPage = {
  id: "bluesky.search",
  type: "search",
  surface: "search",
  matches: (url) => blueskyPageTypeOf(url) === "search",
  extract: extractBlueskySearchItem,
};

export function extractBlueskySearchItem(element: HTMLElement) {
  return extractBlueskyCard(element, { surface: "search" });
}
