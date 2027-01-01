import type { PostDraft } from "../../../../types";
import { buildDouyinDraft, type DouyinPageContext } from "./common";

/**
 * Contract row `douyin.home` — https://www.douyin.com/.
 *
 * The home feed (and the other feed routes without a dedicated extractor,
 * such as /jingxuan) marks each post with feed-item / data-aweme-id, and the
 * card itself carries its permalink, author, caption, cover and counters.
 */
export function extractHomePost(element: HTMLElement, page: DouyinPageContext): PostDraft | null {
  return buildDouyinDraft(element, { href: page.href, surface: page.surface });
}
