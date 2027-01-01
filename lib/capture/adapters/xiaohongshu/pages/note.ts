import type { PostDraft } from "../../../../types";
import { extractXiaohongshuItem } from "./card";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.note` — Note detail, /explore/<note-id>.
 */
export function extractXiaohongshuNoteItem(element: HTMLElement): PostDraft | null {
  return extractXiaohongshuItem(element, "post");
}

export const xiaohongshuNotePage: XiaohongshuPage = {
  id: "xiaohongshu.note",
  type: "note",
  surface: "post",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "note",
  extract: extractXiaohongshuNoteItem,
};
