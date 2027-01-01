import type { Platform } from "../types";

/**
 * The exact host patterns that own an always-on feed content script.
 *
 * This is intentionally narrower than `PLATFORMS[*].hosts`: short-link and
 * redirect hosts (xhslink.com, redd.it, …) do not carry a feed. Both WXT's
 * manifest and the background re-attach code read this one list so a feed
 * can never be matched by a content script but missed by the repair pass.
 */
type FeedPlatform = Exclude<Platform, "web">;

export const FEED_MATCH_PATTERNS: Record<FeedPlatform, string[]> = {
  facebook: ["*://*.facebook.com/*"],
  instagram: ["*://*.instagram.com/*"],
  threads: ["*://*.threads.net/*", "*://*.threads.com/*"],
  x: ["*://*.x.com/*", "*://*.twitter.com/*"],
  xiaohongshu: ["*://*.xiaohongshu.com/*", "*://*.rednote.com/*"],
  reddit: ["*://*.reddit.com/*"],
  hackernews: ["*://news.ycombinator.com/*"],
  // Substack publications can also run on custom domains (for example
  // example.com) where articles keep the same `/p/<slug>` path. The
  // adapter accepts only same-host `/p/` pages with Substack's publication
  // markup, so the narrower `/p/*` match lets those articles be captured
  // without granting access to every path on every site.
  substack: ["*://*.substack.com/*", "*://substack.com/*", "*://*/p/*"],
  bluesky: ["*://bsky.app/*"],
  youtube: ["*://*.youtube.com/*", "*://youtube.com/*", "*://youtu.be/*"],
  weibo: ["*://*.weibo.com/*", "*://*.weibo.cn/*"],
  zhihu: ["*://*.zhihu.com/*"],
  douyin: ["*://*.douyin.com/*"],
};

/** Install-time host access for the supported feeds (needed to re-attach scripts). */
export const FEED_HOST_PERMISSIONS: string[] = Array.from(
  new Set(Object.values(FEED_MATCH_PATTERNS).flat()),
);
