import { extractBlueskyCard } from "./card";
import { blueskyPageTypeOf } from "./page-type";
import type { BlueskyPage } from "./types";

/** bluesky.home — the home timeline (`/`, and any route without a page's path shape). */
export const blueskyHomePage: BlueskyPage = {
  id: "bluesky.home",
  type: "home",
  surface: "home",
  matches: (url) => blueskyPageTypeOf(url) === "home",
  extract: extractBlueskyHomeItem,
};

export function extractBlueskyHomeItem(element: HTMLElement) {
  return extractBlueskyCard(element, { surface: "home" });
}
