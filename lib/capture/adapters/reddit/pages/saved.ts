import type { PostDraft } from "../../../../types";
import { extractRedditCard } from "./card";
import type { RedditPageOf } from "./page-type";

/**
 * Contract row `reddit.saved` — Saved, https://www.reddit.com/saved/.
 */
export function extractRedditSavedPost(element: HTMLElement, page: RedditPageOf<"saved">): PostDraft | null {
  return extractRedditCard(element, page);
}
