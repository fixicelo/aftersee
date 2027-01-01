import type { PostDraft } from "../../../../types";
import { extractXiaohongshuItem } from "./card";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.discovery-item` — Discovery note,
 * /discovery/item/<note-id>. Shares the "post" surface with the /explore/<id>
 * note row, but is its own structural page type and extractor.
 */
export function extractXiaohongshuDiscoveryItem(element: HTMLElement): PostDraft | null {
  return extractXiaohongshuItem(element, "post");
}

export const xiaohongshuDiscoveryItemPage: XiaohongshuPage = {
  id: "xiaohongshu.discovery-item",
  type: "discovery-item",
  surface: "post",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "discovery-item",
  extract: extractXiaohongshuDiscoveryItem,
};
