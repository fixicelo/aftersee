import type { PostDraft } from "../../../../types";
import { extractThreadsCard } from "./card";
import type { ThreadsPageOf } from "./page-type";

/**
 * threads.search — https://www.threads.com/search?q=…
 *
 * Search result cards carry the same post shape as the feed. The query string
 * is the search page's own and must not be mistaken for post data; user rows
 * (no permalink/media/time) are dropped like feed suggestions. Search has no
 * views header, so no card takes one.
 */
export function extractThreadsSearchResult(element: HTMLElement, page: ThreadsPageOf<"search">): PostDraft | null {
  return extractThreadsCard(element, page, { dropChromeCards: true, pageHeaderViews: false });
}
