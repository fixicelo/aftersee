import type { PostDraft } from "../../../../types";
import { extractHotItem } from "../surfaces";

/**
 * Contract row `zhihu.hot` — one `.HotItem` on /hot.
 */
export function extractHotListItem(element: HTMLElement): PostDraft | null {
  return extractHotItem(element);
}
