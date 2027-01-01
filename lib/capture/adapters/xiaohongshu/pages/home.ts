import type { PostDraft } from "../../../../types";
import { extractXiaohongshuItem } from "./card";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.home` — the Explore feed,
 * https://www.xiaohongshu.com/explore.
 */
export function extractXiaohongshuHomeItem(element: HTMLElement): PostDraft | null {
  return extractXiaohongshuItem(element, "home");
}

export const xiaohongshuHomePage: XiaohongshuPage = {
  id: "xiaohongshu.home",
  type: "home",
  surface: "home",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "home",
  extract: extractXiaohongshuHomeItem,
};
