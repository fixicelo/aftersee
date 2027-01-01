import type { PostDraft } from "../../../../types";
import { extractRedditCard } from "./card";
import type { RedditPageOf } from "./page-type";

/**
 * Contract row `reddit.post` — Post comments page,
 * https://www.reddit.com/r/example/comments/abc123/some-title/.
 */
export function extractRedditPost(element: HTMLElement, page: RedditPageOf<"post">): PostDraft | null {
  return extractRedditCard(element, page);
}
