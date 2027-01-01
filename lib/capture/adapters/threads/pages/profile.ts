import type { PostDraft } from "../../../../types";
import { extractThreadsCard } from "./card";
import type { ThreadsPageOf } from "./page-type";

/**
 * threads.profile — https://www.threads.com/@handle
 *
 * A profile page's own header links the author's follower count; the shared
 * card reader takes it because the page surface is "profile" and the URL names
 * the same handle. Other pages and other handles never lend their header.
 */
export function extractThreadsProfilePost(element: HTMLElement, page: ThreadsPageOf<"profile">): PostDraft | null {
  return extractThreadsCard(element, page, { dropChromeCards: true, pageHeaderViews: false });
}
