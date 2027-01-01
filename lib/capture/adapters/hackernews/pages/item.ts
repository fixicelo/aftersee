import type { PostDraft } from "../../../../types";
import { extractHackerNewsStory } from "./story-draft";

/**
 * Contract row `hackernews.item` — https://news.ycombinator.com/item?id=<id>.
 * The submission row inside `table.fatitem` carries the full self-text
 * (`div.toptext`) and the poll options on top of the feed-row fields.
 */
export function extractHackerNewsItem(element: HTMLElement): PostDraft | null {
  return extractHackerNewsStory(element, "post");
}
