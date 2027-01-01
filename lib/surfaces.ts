import type { AutoPlatform } from "./platforms";
import type { Surface } from "./types";

/**
 * Page contexts shown in Settings, per platform. "unknown" is the catch-all,
 * listed last, so turning every switch off really turns the platform's
 * automatic capture off.
 */
export const SURFACES_BY_PLATFORM: Record<AutoPlatform, readonly Surface[]> = {
  facebook: ["home", "profile", "group", "explore", "reels", "search", "saved", "post", "unknown"],
  instagram: ["home", "profile", "explore", "reels", "saved", "post", "unknown"],
  threads: ["home", "profile", "search", "saved", "post", "unknown"],
  x: ["home", "profile", "explore", "search", "saved", "post", "unknown"],
  youtube: ["home", "profile", "reels", "search", "post", "unknown"],
  zhihu: ["home", "profile", "explore", "search", "post", "unknown"],
  weibo: ["home", "profile", "search", "post", "unknown"],
  douyin: ["home", "profile", "search", "post", "unknown"],
  substack: ["home", "search", "post", "unknown"],
  hackernews: ["home", "profile", "post", "unknown"],
  bluesky: ["home", "profile", "search", "post", "unknown"],
  xiaohongshu: ["home", "profile", "explore", "reels", "search", "post", "unknown"],
  reddit: ["home", "profile", "forum", "search", "saved", "post", "unknown"],
};
