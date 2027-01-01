import { extractBlueskyCard } from "./card";
import { blueskyPageTypeOf } from "./page-type";
import type { BlueskyPage } from "./types";

/** bluesky.post — a post permalink and its thread. */
export const blueskyPostPage: BlueskyPage = {
  id: "bluesky.post",
  type: "post",
  surface: "post",
  matches: (url) => blueskyPageTypeOf(url) === "post",
  extract: extractBlueskyPostItem,
};

export function extractBlueskyPostItem(element: HTMLElement) {
  return extractBlueskyCard(element, { surface: "post" });
}
