import type { PostDraft } from "../../../../types";
import { extractYoutubeCard } from "./card";

/**
 * Contract row `youtube.search` — https://www.youtube.com/results?search_query=…
 */
export function extractYoutubeSearch(element: HTMLElement): PostDraft | null {
  return extractYoutubeCard(element, "search");
}
