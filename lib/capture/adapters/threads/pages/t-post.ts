import type { PostDraft } from "../../../../types";
import { extractThreadsCard } from "./card";
import type { ThreadsPageOf } from "./page-type";

/**
 * threads.t-post — https://www.threads.com/t/CODE (short permalink)
 *
 * The short URL classifies as the post surface and its code is the URL's last
 * segment, so the same root-post views rule as the full permalink applies.
 */
export function extractThreadsShortPermalinkPost(element: HTMLElement, page: ThreadsPageOf<"t-post">): PostDraft | null {
  return extractThreadsCard(element, page, { dropChromeCards: true, pageHeaderViews: true });
}
