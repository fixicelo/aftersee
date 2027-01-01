import type { PostDraft } from "../../../../types";
import { searchResultDraft } from "../search";
import { SEARCH_RESULT_SELECTOR } from "../shared";
import { extractRedditCard } from "./card";
import type { RedditPageOf } from "./page-type";

/**
 * Contract row `reddit.search` — Search results, https://www.reddit.com/search/?q=test.
 *
 * Search rows are `[data-testid='search-post-unit']`, not `<shreddit-post>`:
 * their author/subreddit/nsfw data lives in faceplate telemetry rather than
 * card attributes. Ordinary shreddit cards that share the page still take the
 * generic card path.
 */
export function extractRedditSearchResult(
  element: HTMLElement,
  page: RedditPageOf<"search">,
): PostDraft | null {
  if (element.matches(SEARCH_RESULT_SELECTOR)) return searchResultDraft(element, page.surface, page.url);
  return extractRedditCard(element, page);
}
