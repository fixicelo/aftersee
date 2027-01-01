import type { PostDraft } from "../../../../types";
import { extractXiaohongshuItem } from "./card";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.red-video` — the RED short-video feed,
 * https://www.xiaohongshu.com/red_video.
 */
export function extractXiaohongshuRedVideoItem(element: HTMLElement): PostDraft | null {
  return extractXiaohongshuItem(element, "reels");
}

export const xiaohongshuRedVideoPage: XiaohongshuPage = {
  id: "xiaohongshu.red-video",
  type: "red-video",
  surface: "reels",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "red-video",
  extract: extractXiaohongshuRedVideoItem,
};
