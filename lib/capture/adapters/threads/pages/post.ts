import type { PostDraft } from "../../../../types";
import { extractThreadsCard } from "./card";
import type { ThreadsPageOf } from "./page-type";

/**
 * threads.post — https://www.threads.com/@handle/post/CODE
 *
 * Only the card whose permalink code matches the page URL may take the
 * page-level "Thread / N views" header; replies and sidebar cards rendered on
 * the same page do not.
 */
export function extractThreadsPostPermalink(element: HTMLElement, page: ThreadsPageOf<"post">): PostDraft | null {
  return extractThreadsCard(element, page, { dropChromeCards: true, pageHeaderViews: true });
}
