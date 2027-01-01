import type { Surface } from "../../../../types";
import { xBookmarksPage } from "./bookmarks";
import { xExplorePage } from "./explore";
import { xHomeFeedPage } from "./home-feed";
import { xLikesPage } from "./likes";
import { xPostPage } from "./post";
import { xProfilePage } from "./profile";
import { xSearchPage } from "./search";
import type { XPage, XPageType } from "./types";

export type { XPage, XPageType } from "./types";

/** One page reader per X contract row, in contract order. */
export const X_PAGES: readonly XPage[] = [
  xHomeFeedPage,
  xProfilePage,
  xPostPage,
  xExplorePage,
  xSearchPage,
  xBookmarksPage,
  xLikesPage,
];

/** The page reader for a URL, or null for routes with no X contract page. */
export function xPageForUrl(url: URL, root?: ParentNode | null): XPage | null {
  return X_PAGES.find((page) => page.matches(url, root)) ?? null;
}

/** The context surface for a URL; unknown routes keep the old "unknown". */
export function xSurfaceForUrl(url: URL, root?: ParentNode | null): Surface {
  return xPageForUrl(url, root)?.surface ?? "unknown";
}

/** The X contract page type a URL is, or null for an unknown route. */
export function xPageTypeForUrl(url: URL, root?: ParentNode | null): XPageType | null {
  return xPageForUrl(url, root)?.type ?? null;
}
