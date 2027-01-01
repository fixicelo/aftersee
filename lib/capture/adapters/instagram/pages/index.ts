import type { IgPage, IgPageType } from "./types";
import { instagramExplorePage } from "./explore";
import { instagramHomeFeedPage } from "./home-feed";
import { instagramPostPage } from "./post";
import { instagramProfilePage } from "./profile";
import { instagramReelPermalinkPage } from "./reel-permalink";
import { instagramReelsPage } from "./reels";
import { instagramSavedPage } from "./saved";
import { instagramStoryPage } from "./story";
import { instagramTvPage } from "./tv";

export type { IgPage, IgPageType, } from "./types";

/**
 * One page reader per Instagram contract row. The order follows the old
 * igFindItems guard order so overlapping URLs keep resolving the same way:
 * a /<user>/reel/<code>/ watch URL is a watch page before anything else,
 * and /explore/... is explored as a grid before the /p/ or /reel/ suffix in
 * it could be read as a single post.
 */
export const IG_PAGES: readonly IgPage[] = [
  instagramStoryPage,
  instagramReelsPage,
  instagramReelPermalinkPage,
  instagramExplorePage,
  instagramTvPage,
  instagramPostPage,
  instagramSavedPage,
  instagramHomeFeedPage,
  instagramProfilePage,
];

/** The page reader for a URL, or null for routes with no contract page. */
export function igPageFor(pathname: string): IgPage | null {
  return IG_PAGES.find((page) => page.matches(pathname)) ?? null;
}

/** The Instagram contract page type for a URL, or null for an unknown route. */
export function igPageTypeFor(pathname: string): IgPageType | null {
  return igPageFor(pathname)?.type ?? null;
}
