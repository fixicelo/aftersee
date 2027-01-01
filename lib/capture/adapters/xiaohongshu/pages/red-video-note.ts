import type { PostDraft } from "../../../../types";
import { extractXiaohongshuItem } from "./card";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.red-video-note` — the RED short-video detail view,
 * https://www.xiaohongshu.com/red_video/<note-id>.
 */
export function extractXiaohongshuRedVideoNoteItem(element: HTMLElement): PostDraft | null {
  return extractXiaohongshuItem(element, "post");
}

export const xiaohongshuRedVideoNotePage: XiaohongshuPage = {
  id: "xiaohongshu.red-video-note",
  type: "red-video-note",
  surface: "post",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "red-video-note",
  extract: extractXiaohongshuRedVideoNoteItem,
};
