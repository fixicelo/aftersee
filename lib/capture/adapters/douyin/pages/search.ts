import type { PostDraft, PostStats } from "../../../../types";
import { statsOf } from "../stats";
import { buildDouyinDraft, type DouyinPageContext } from "./common";

/**
 * Contract row `douyin.search` — https://www.douyin.com/search/<query>.
 *
 * Search result cards are `.search-result-card`s inside a
 * `#waterfall_item_<aweme id>` wrapper: they carry no anchor and no
 * data-aweme-id, so the wrapper id supplies the permalink (links.ts). The page
 * context records where the post was seen as `search`. The /search/<term> path
 * is classified before any keyword-looking path segment (for example
 * /search/video) can be mistaken for a detail route.
 *
 * The card's cover shows the duration badge followed by the count beside its
 * heart action icon. The shared counter reader interprets a "duration → count"
 * pair as a view count; on a search card that number is the like counter.
 */
function searchStatsOf(element: HTMLElement): PostStats | undefined {
  const stats = statsOf(element);
  if (!stats) return undefined;
  if (stats.reactions === undefined && stats.views !== undefined) {
    const { views, ...rest } = stats;
    return { ...rest, reactions: views };
  }
  return stats;
}

export function extractSearchResult(element: HTMLElement, page: DouyinPageContext): PostDraft | null {
  return buildDouyinDraft(element, {
    href: page.href,
    surface: page.surface,
    stats: searchStatsOf(element),
  });
}
