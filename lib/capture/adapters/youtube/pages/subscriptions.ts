import type { PostDraft } from "../../../../types";
import { extractYoutubeCard } from "./card";

/**
 * Contract row `youtube.subscriptions` — https://www.youtube.com/feed/subscriptions.
 * Same generic `home` Surface as the home feed, but its own route, page type
 * and extractor file.
 */
export function extractYoutubeSubscriptions(element: HTMLElement): PostDraft | null {
  return extractYoutubeCard(element, "subscriptions");
}
