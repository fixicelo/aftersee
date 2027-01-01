import type { PostDraft } from "../../../../types";
import { buildDouyinDraft, detailPermalinkOf, type DouyinPageContext } from "./common";

/**
 * Contract row `douyin.note` — https://www.douyin.com/note/<id>.
 *
 * A note is the image-note detail page type. Its id attributes carry no kind,
 * so without the /note/<id> route the shared attribute reader would default
 * the draft to a video permalink. The detail extractor uses the page route as
 * the kind + canonical URL when the root id agrees with the URL.
 */
export function extractNoteDetail(element: HTMLElement, page: DouyinPageContext): PostDraft | null {
  return buildDouyinDraft(element, {
    href: page.href,
    surface: page.surface,
    permalink: detailPermalinkOf(element, page),
  });
}
