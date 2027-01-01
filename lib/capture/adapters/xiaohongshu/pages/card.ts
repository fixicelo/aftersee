import type { PostDraft, Surface } from "../../../../types";
import { extractCard } from "../cards";
import { activeDetailRoot, detailRootFor, extractDetail } from "../detailextract";

/**
 * Shared Xiaohongshu item reader. Every page type owns its extractor module
 * and supplies the page's contract surface; the DOM reading itself (open
 * detail overlay vs feed/search/profile card) is the same on each page.
 *
 * The detail overlay can be mounted over any list URL, so the detail-vs-card
 * choice stays DOM-driven exactly as it was before the page split.
 */
export function extractXiaohongshuItem(element: HTMLElement, surface: Surface): PostDraft | null {
  const active = activeDetailRoot(element.ownerDocument);
  if (active && active !== element && !active.contains(element) && !element.contains(active)) {
    // A recommendation card behind the open detail overlay is not a post.
    return null;
  }
  const detail = detailRootFor(element);
  if (detail) return extractDetail(detail, surface);
  return extractCard(element, surface);
}
