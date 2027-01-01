import type { PostDraft } from "../../../../types";
import { extractRedditCard } from "./card";
import type { RedditPageOf } from "./page-type";

/**
 * Contract row `reddit.home` — Reddit home, https://www.reddit.com/.
 */
export function extractRedditHomePost(element: HTMLElement, page: RedditPageOf<"home">): PostDraft | null {
  return extractRedditCard(element, page);
}
