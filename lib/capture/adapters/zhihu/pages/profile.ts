import type { PostDraft } from "../../../../types";
import { extractFeedCard } from "../surfaces";

/**
 * Contract row `zhihu.profile` — `.ContentItem` cards on /people/<handle>.
 */
export function extractProfileCard(element: HTMLElement): PostDraft | null {
  return extractFeedCard(element);
}
