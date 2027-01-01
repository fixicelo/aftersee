import { extractBlueskyCard } from "./card";
import { blueskyPageTypeOf } from "./page-type";
import type { BlueskyPage } from "./types";

/** bluesky.profile — a profile page and its posts tab. */
export const blueskyProfilePage: BlueskyPage = {
  id: "bluesky.profile",
  type: "profile",
  surface: "profile",
  matches: (url) => blueskyPageTypeOf(url) === "profile",
  extract: extractBlueskyProfileItem,
};

export function extractBlueskyProfileItem(element: HTMLElement) {
  return extractBlueskyCard(element, { surface: "profile" });
}
