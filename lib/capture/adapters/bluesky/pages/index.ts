import type { Surface } from "../../../../types";
import { blueskyHomePage } from "./home";
import { blueskyPostPage } from "./post";
import { blueskyProfilePage } from "./profile";
import { blueskySearchPage } from "./search";
import type { BlueskyPage, BlueskyPageType } from "./types";

export type { BlueskyPage, BlueskyPageType } from "./types";
export { blueskyPageTypeOf } from "./page-type";
export { extractBlueskyHomeItem } from "./home";
export { extractBlueskyProfileItem } from "./profile";
export { extractBlueskyPostItem } from "./post";
export { extractBlueskySearchItem } from "./search";

/** One page reader per Bluesky contract row, in contract order. */
export const BLUESKY_PAGES: readonly BlueskyPage[] = [
  blueskyHomePage,
  blueskyProfilePage,
  blueskyPostPage,
  blueskySearchPage,
];

/**
 * The page reader for a URL. Routes without a contract page keep Bluesky's
 * original fallback: the home reader.
 */
export function blueskyPageForUrl(url: URL): BlueskyPage {
  return BLUESKY_PAGES.find((page) => page.matches(url)) ?? blueskyHomePage;
}

/** The context surface for a URL (unknown routes keep "home"). */
export function blueskySurfaceForUrl(url: URL): Surface {
  return blueskyPageForUrl(url).surface;
}

/** The Bluesky contract page type for a URL. */
export function blueskyPageTypeForUrl(url: URL): BlueskyPageType {
  return blueskyPageForUrl(url).type;
}
