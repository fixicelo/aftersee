import type { PostDraft } from "../../../../types";
import { extractRedditCard } from "./card";
import type { RedditPageOf } from "./page-type";

/**
 * Contract row `reddit.subreddit` — Subreddit forum, https://www.reddit.com/r/example/.
 */
export function extractRedditSubredditPost(
  element: HTMLElement,
  page: RedditPageOf<"subreddit">,
): PostDraft | null {
  return extractRedditCard(element, page);
}
