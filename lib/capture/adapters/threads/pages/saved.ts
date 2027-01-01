import type { PostDraft } from "../../../../types";
import { extractThreadsCard } from "./card";
import type { ThreadsPageOf } from "./page-type";

/**
 * threads.saved — https://www.threads.com/saved
 *
 * Saved posts are rendered as ordinary cards; the page only contributes its
 * "saved" context. It has no permalink header, so no card takes page views.
 */
export function extractThreadsSavedPost(element: HTMLElement, page: ThreadsPageOf<"saved">): PostDraft | null {
  return extractThreadsCard(element, page, { dropChromeCards: true, pageHeaderViews: false });
}
