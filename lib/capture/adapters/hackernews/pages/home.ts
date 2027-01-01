import type { PostDraft } from "../../../../types";
import { extractHackerNewsStory } from "./story-draft";

/**
 * Contract row `hackernews.home` — https://news.ycombinator.com/ (also the
 * Ask list and /jobs, which render the same story-row shape).
 */
export function extractHackerNewsHome(element: HTMLElement): PostDraft | null {
  return extractHackerNewsStory(element, "home");
}
