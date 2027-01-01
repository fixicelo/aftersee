import type { PostDraft } from "../../../../types";
import { extractYoutubeCard } from "./card";

/**
 * Contract row `youtube.channel` — channel tabs (/@handle, /channel/…, /c/…,
 * /user/…).
 */
export function extractYoutubeChannel(element: HTMLElement): PostDraft | null {
  return extractYoutubeCard(element, "channel");
}
