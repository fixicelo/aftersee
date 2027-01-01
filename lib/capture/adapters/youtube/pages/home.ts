import type { PostDraft } from "../../../../types";
import { extractYoutubeCard } from "./card";

/**
 * Contract row `youtube.home` — the algorithmic home feed, https://www.youtube.com/.
 */
export function extractYoutubeHome(element: HTMLElement): PostDraft | null {
  return extractYoutubeCard(element, "home");
}
