import { xiaohongshuDiscoveryItemPage } from "./discovery-item";
import { xiaohongshuHomePage } from "./home";
import { xiaohongshuLiveListPage } from "./live-list";
import { xiaohongshuLivestreamPage } from "./livestream";
import { xiaohongshuNotePage } from "./note";
import { xiaohongshuPageTypeForUrl, xiaohongshuSurfaceForUrl } from "./page-type";
import { xiaohongshuProfilePage } from "./profile";
import { xiaohongshuRedVideoPage } from "./red-video";
import { xiaohongshuRedVideoNotePage } from "./red-video-note";
import { xiaohongshuSearchPage } from "./search";
import type { XiaohongshuPage } from "./types";

export type { XiaohongshuPage, XiaohongshuPageType } from "./types";
export { xiaohongshuPageTypeForUrl, xiaohongshuSurfaceForUrl };
export { extractXiaohongshuHomeItem } from "./home";
export { extractXiaohongshuSearchItem } from "./search";
export { extractXiaohongshuNoteItem } from "./note";
export { extractXiaohongshuDiscoveryItem } from "./discovery-item";
export { extractXiaohongshuProfileItem } from "./profile";
export { extractXiaohongshuRedVideoItem } from "./red-video";
export { extractXiaohongshuRedVideoNoteItem } from "./red-video-note";
export { extractXiaohongshuLiveListItem } from "./live-list";
export { extractXiaohongshuLivestreamItem } from "./livestream";

/** One page reader per Xiaohongshu contract row, in contract order. */
export const XIAOHONGSHU_PAGES: readonly XiaohongshuPage[] = [
  xiaohongshuHomePage,
  xiaohongshuSearchPage,
  xiaohongshuNotePage,
  xiaohongshuDiscoveryItemPage,
  xiaohongshuProfilePage,
  xiaohongshuRedVideoPage,
  xiaohongshuRedVideoNotePage,
  xiaohongshuLiveListPage,
  xiaohongshuLivestreamPage,
];

/** The page reader for a URL, or null for routes outside the contract. */
export function xiaohongshuPageForUrl(url: URL): XiaohongshuPage | null {
  return XIAOHONGSHU_PAGES.find((page) => page.matches(url)) ?? null;
}
