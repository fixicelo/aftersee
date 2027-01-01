import type { PostDraft } from "../../../../types";
import { extractWeiboCard } from "../card";

/**
 * Contract row `weibo.post` — Post permalink, https://weibo.com/<uid>/<mid>.
 */
export function extractPostPermalink(element: HTMLElement): PostDraft | null {
  return extractWeiboCard(element, "post");
}
