import type { PostDraft } from "../../../../types";
import { extractRedditCard } from "./card";
import type { RedditPageOf } from "./page-type";

/**
 * Contract row `reddit.profile` — User profile, https://www.reddit.com/user/example_user/.
 */
export function extractRedditProfilePost(
  element: HTMLElement,
  page: RedditPageOf<"profile">,
): PostDraft | null {
  return extractRedditCard(element, page);
}
