import type { PostDraft } from "../../../../types";
import { extractFeedCard } from "../surfaces";

/**
 * Contract row `zhihu.home` — home/follow feed cards, https://www.zhihu.com/.
 */
export function extractHomeCard(element: HTMLElement): PostDraft | null {
  return extractFeedCard(element);
}
