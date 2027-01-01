import type { PostDraft } from "../../../../types";
import { extractThreadsCard } from "./card";
import type { ThreadsPageOf } from "./page-type";

/**
 * threads.home-feed — https://www.threads.com/
 *
 * The home feed mixes real posts with "people to follow" suggestion cards
 * (no permalink, no media, no timestamp, ending in a follower count). Those are
 * dropped; the feed never owns a permalink page's views header.
 */
export function extractThreadsHomeFeed(element: HTMLElement, page: ThreadsPageOf<"home">): PostDraft | null {
  return extractThreadsCard(element, page, { dropChromeCards: true, pageHeaderViews: false });
}
