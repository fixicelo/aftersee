import type { PostDraft } from "../../../../types";
import { extractWeiboCard } from "../card";

/**
 * Contract row `weibo.profile` — User timeline, https://weibo.com/u/<uid>.
 */
export function extractProfilePost(element: HTMLElement): PostDraft | null {
  return extractWeiboCard(element, "profile");
}
