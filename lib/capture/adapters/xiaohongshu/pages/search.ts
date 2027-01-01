import type { PostDraft } from "../../../../types";
import { extractXiaohongshuItem } from "./card";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.search` — Search results,
 * https://www.xiaohongshu.com/search_result?keyword=test.
 */
export function extractXiaohongshuSearchItem(element: HTMLElement): PostDraft | null {
  return extractXiaohongshuItem(element, "search");
}

export const xiaohongshuSearchPage: XiaohongshuPage = {
  id: "xiaohongshu.search",
  type: "search",
  surface: "search",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "search",
  extract: extractXiaohongshuSearchItem,
};
