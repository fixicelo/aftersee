import type { PostDraft } from "../../../../types";
import { buildDouyinDraft, detailPermalinkOf, type DouyinPageContext } from "./common";

/**
 * Contract row `douyin.video` — https://www.douyin.com/video/<id>.
 *
 * A dedicated video page is one detail root. `/video/<id>` is a structural
 * fallback for the id/kind when the detail root exposes only the generic
 * data-e2e-aweme-id attribute (which has no video-vs-note kind).
 */
export function extractVideoDetail(element: HTMLElement, page: DouyinPageContext): PostDraft | null {
  return buildDouyinDraft(element, {
    href: page.href,
    surface: page.surface,
    permalink: detailPermalinkOf(element, page),
  });
}
