import type { PostDraft } from "../../../../types";
import { extractWeiboCard } from "../card";

/**
 * Contract row `weibo.home` — Home timeline, https://weibo.com/.
 */
export function extractHomePost(element: HTMLElement): PostDraft | null {
  return extractWeiboCard(element, "home");
}
