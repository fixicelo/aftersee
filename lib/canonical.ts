import { derivedId } from "./hash";
import type { Platform, PostKind } from "./types";
import { removeSearchParams } from "./url";

export interface Permalink {
  externalId: string;
  /** Clean link for sharing: canonical host, tracking params removed. */
  canonicalUrl: string;
  /** The URL exactly as the feed exposed it, including signed params. */
  observedUrl: string;
  kind: PostKind;
}

/** Parsers do not know the raw anchor URL; the dispatcher attaches it. */
type ParsedPermalink = Omit<Permalink, "observedUrl">;

const ORIGIN: Record<Platform, string> = {
  facebook: "https://www.facebook.com",
  instagram: "https://www.instagram.com",
  threads: "https://www.threads.com",
  x: "https://x.com",
  xiaohongshu: "https://www.xiaohongshu.com",
  reddit: "https://www.reddit.com",
  hackernews: "https://news.ycombinator.com",
  substack: "https://substack.com",
  bluesky: "https://bsky.app",
  youtube: "https://www.youtube.com",
  weibo: "https://weibo.com",
  zhihu: "https://www.zhihu.com",
  douyin: "https://www.douyin.com",
  web: "https://example.com",
};

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "igshid",
  "igsh",
  "mibextid",
  "ref",
  "refsrc",
  "slsource",
  "share_url",
  "_rdr",
  "__cft__",
  "__tn__",
  "__eep__",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
]);

function isTrackingParam(name: string): boolean {
  const key = name.toLowerCase();
  return TRACKING_PARAMS.has(key) || key.startsWith("utm_") || key.startsWith("__");
}

function canonicalHost(platform: Platform): string {
  return new URL(ORIGIN[platform]).hostname;
}

function hostBelongsTo(platform: Platform, hostname: string): boolean {
  const host = hostname.replace(/^www\./, "").replace(/^m\./, "").replace(/^web\./, "");
  switch (platform) {
    case "facebook":
      return /(^|\.)facebook\.com$/.test(host);
    case "instagram":
      return /(^|\.)instagram\.com$/.test(host);
    case "threads":
      return /(^|\.)threads\.(com|net)$/.test(host);
    case "x":
      return /(^|\.)(x|twitter)\.com$/.test(host);
    case "xiaohongshu":
      return /(^|\.)(xiaohongshu|xhslink|rednote)\.com$/.test(host);
    case "reddit":
      return /(^|\.)(reddit|redd\.it)\b/.test(host);
    case "hackernews":
      return /(^|\.)ycombinator\.com$/.test(host);
    case "substack":
      return /(^|\.)substack\.com$/.test(host);
    case "bluesky":
      return /(^|\.)bsky\.app$/.test(host);
    case "youtube":
      return /(^|\.)(youtube\.com|youtu\.be)$/.test(host);
    case "weibo":
      return /(^|\.)(weibo\.com|weibo\.cn)$/.test(host);
    case "zhihu":
      return /(^|\.)zhihu\.com$/.test(host);
    case "douyin":
      return /(^|\.)douyin\.com$/.test(host);
    case "web":
      return false;
  }
  return false;
}

function withQuery(path: string, params: Array<[string, string]>): string {
  const url = new URL(path, ORIGIN.facebook);
  for (const [key, value] of params) url.searchParams.set(key, value);
  return url.pathname + url.search;
}

function fbPermalink(url: URL, path: string): ParsedPermalink | null {
  const q = url.searchParams;

  // Full-screen Facebook Stories (clicked from the tray). The token after the
  // owner id is an opaque, URL-safe cache key ("Uzpf…"); keep it verbatim so
  // the same story re-opens even if its display id changes.
  const fbStory = path.match(/^\/stories\/(\d+)\/([^/]+)$/);
  if (fbStory) {
    return {
      externalId: `${fbStory[1]}-${fbStory[2]}`,
      canonicalUrl: `https://www.facebook.com/stories/${fbStory[1]}/${fbStory[2]}/`,
      kind: "story",
    };
  }

  const reel = path.match(/^\/reel\/(\d+)/);
  if (reel) {
    return { externalId: reel[1]!, canonicalUrl: `${ORIGIN.facebook}/reel/${reel[1]}/`, kind: "reel" };
  }

  if (path === "/watch" || path === "/watch/") {
    const v = q.get("v");
    if (v) return { externalId: v, canonicalUrl: `https://www.facebook.com/watch/?v=${v}`, kind: "video" };
  }

  const video = path.match(/\/videos\/(\d+)/);
  if (video) {
    return { externalId: video[1]!, canonicalUrl: `${ORIGIN.facebook}/videos/${video[1]}/`, kind: "video" };
  }
  if (path === "/video.php") {
    const v = q.get("v");
    if (v) return { externalId: v, canonicalUrl: `https://www.facebook.com/watch/?v=${v}`, kind: "video" };
  }

  const fbid = q.get("fbid");
  if (fbid && (path === "/photo" || path === "/photo/" || path === "/photo.php")) {
    return {
      externalId: fbid,
      canonicalUrl: `https://www.facebook.com/photo/?fbid=${fbid}`,
      kind: "photo",
    };
  }

  const storyFbid = q.get("story_fbid");
  if (storyFbid && (path === "/permalink.php" || path === "/story.php")) {
    const owner = q.get("id");
    const query = owner ? `?story_fbid=${storyFbid}&id=${owner}` : `?story_fbid=${storyFbid}`;
    return {
      externalId: storyFbid,
      canonicalUrl: `${ORIGIN.facebook}${path}${query}`,
      kind: "story",
    };
  }

  const groupPost = path.match(/^\/groups\/([^/]+)\/posts\/([^/]+)/);
  if (groupPost) {
    return {
      externalId: groupPost[2]!,
      canonicalUrl: `https://www.facebook.com/groups/${groupPost[1]}/posts/${groupPost[2]}/`,
      kind: "post",
    };
  }
  const groupPermalink = path.match(/^\/groups\/([^/]+)\/permalink\/([^/]+)/);
  if (groupPermalink) {
    return {
      externalId: groupPermalink[2]!,
      canonicalUrl: `https://www.facebook.com/groups/${groupPermalink[1]}/posts/${groupPermalink[2]}/`,
      kind: "post",
    };
  }
  const groupMulti = path.match(/^\/groups\/([^/]+)\/?$/);
  const multi = q.get("multi_permalinks");
  if (groupMulti && multi) {
    return {
      externalId: multi,
      canonicalUrl: `https://www.facebook.com/groups/${groupMulti[1]}/posts/${multi}/`,
      kind: "post",
    };
  }

  // Share sheets hand out opaque redirect links; they still resolve for a while
  // and are the only permalink some ads/suggested cards expose.
  const share = path.match(/^\/share\/(p|v|r)\/([^/]+)/);
  if (share) {
    return {
      externalId: `share-${share[1]}-${share[2]}`,
      canonicalUrl: `${ORIGIN.facebook}/share/${share[1]}/${share[2]}/`,
      kind: share[1] === "v" ? "video" : "post",
    };
  }

  const pagePost = path.match(/^\/([^/]+)\/posts\/([^/]+)/);
  if (pagePost && !["groups", "watch", "reel", "share"].includes(pagePost[1]!)) {
    return {
      externalId: pagePost[2]!,
      canonicalUrl: `${ORIGIN.facebook}/${pagePost[1]}/posts/${pagePost[2]}/`,
      kind: "post",
    };
  }

  const pageVideo = path.match(/^\/([^/]+)\/videos\/([^/]+)/);
  if (pageVideo) {
    return {
      externalId: pageVideo[2]!,
      canonicalUrl: `${ORIGIN.facebook}${path}/`,
      kind: "video",
    };
  }

  if (storyFbid) {
    return {
      externalId: storyFbid,
      canonicalUrl: `${ORIGIN.facebook}${withQuery(path, [["story_fbid", storyFbid]])}`,
      kind: "story",
    };
  }

  return null;
}

function igPermalink(url: URL, path: string): ParsedPermalink | null {
  const post = path.match(/^\/p\/([A-Za-z0-9_-]+)/);
  if (post) {
    return { externalId: post[1]!, canonicalUrl: `${ORIGIN.instagram}/p/${post[1]}/`, kind: "post" };
  }
  // Instagram now emits author-qualified permalinks on post pages and in
  // share links: /username/p/<code>/ and /username/reel/<code>/.
  const ownedPost = path.match(/^\/[^/]+\/p\/([A-Za-z0-9_-]+)/);
  if (ownedPost && !["explore", "stories", "reels", "tv"].includes(ownedPost[0].split("/")[1]!)) {
    return { externalId: ownedPost[1]!, canonicalUrl: `${ORIGIN.instagram}/p/${ownedPost[1]}/`, kind: "post" };
  }
  // Route words that follow /reels/ are not shortcodes: /reels/audio/<id>
  // is a soundtrack page shared by many reels. Treating "audio" as the id
  // made every such reel overwrite the same archive record.
  const RESERVED = new Set(["audio", "explore", "stories", "reels", "reel", "tv", "p", "accounts", "direct", "emails"]);
  const reel = path.match(/^\/reels?\/([A-Za-z0-9_-]+)/);
  if (reel && !RESERVED.has(reel[1]!.toLowerCase())) {
    // Instagram treats /reels/ and /reel/ as the same object; /reel/ is canonical.
    return { externalId: reel[1]!, canonicalUrl: `${ORIGIN.instagram}/reel/${reel[1]}/`, kind: "reel" };
  }
  const ownedReel = path.match(/^\/[^/]+\/reels?\/([A-Za-z0-9_-]+)/);
  if (ownedReel && !RESERVED.has(ownedReel[1]!.toLowerCase())) {
    return { externalId: ownedReel[1]!, canonicalUrl: `${ORIGIN.instagram}/reel/${ownedReel[1]}/`, kind: "reel" };
  }
  const tv = path.match(/^\/tv\/([A-Za-z0-9_-]+)/);
  if (tv) {
    return { externalId: tv[1]!, canonicalUrl: `${ORIGIN.instagram}/tv/${tv[1]}/`, kind: "video" };
  }
  const story = path.match(/^\/stories\/([^/]+)\/(\d+)/);
  if (story) {
    return {
      externalId: `${story[1]}-${story[2]}`,
      canonicalUrl: `${ORIGIN.instagram}/stories/${story[1]}/${story[2]}/`,
      kind: "story",
    };
  }
  return null;
}

function xPermalink(url: URL, path: string): ParsedPermalink | null {
  const status = path.match(/^\/([^/]+)\/status\/(\d+)/);
  if (status) {
    return {
      externalId: status[2]!,
      canonicalUrl: `${ORIGIN.x}/${status[1]}/status/${status[2]}`,
      kind: "post",
    };
  }
  return null;
}

function xiaohongshuPermalink(url: URL, path: string): ParsedPermalink | null {
  const note = path.match(/^\/(?:explore|discovery\/item|red_video)\/([A-Za-z0-9]+)/);
  if (note) {
    const token = url.searchParams.get("xsec_token");
    const source = url.searchParams.get("xsec_source") ?? "pc_feed";
    if (token) {
      // Xiaohongshu note URLs are signed: /explore/<id> alone bounces to the
      // login wall, while the xsec_token copy opens the exact note. The token
      // stays in the observed URL (for "open original"); the share link must
      // not carry a signature, so it points at the unsigned rednote mirror.
      return {
        externalId: note[1]!,
        canonicalUrl: `https://www.rednote.com/discovery/item/${note[1]}`,
        kind: "note",
      };
    }
    // rednote's home feed links to /discovery/item/<id> without a token. That
    // URL opens the note directly, whereas a bare xiaohongshu /explore/<id>
    // would just ask the reader to log in again.
    return {
      externalId: note[1]!,
      canonicalUrl: `https://www.rednote.com/discovery/item/${note[1]}`,
      kind: "note",
    };
  }
  // A livestream room has its own route (the room id is also the permalink).
  const live = path.match(/^\/livestream\/([A-Za-z0-9]+)/);
  if (live) {
    return {
      externalId: live[1]!,
      canonicalUrl: `https://www.xiaohongshu.com/livestream/${live[1]}`,
      kind: "video",
    };
  }
  return null;
}

function hackernewsPermalink(url: URL, path: string): ParsedPermalink | null {
  if (path !== "/item") return null;
  const id = url.searchParams.get("id");
  if (!id || !/^\d+$/.test(id)) return null;
  return {
    externalId: id,
    canonicalUrl: `${ORIGIN.hackernews}/item?id=${id}`,
    kind: "post",
  };
}

function substackPermalink(url: URL, path: string): ParsedPermalink | null {
  const post = path.match(/^\/p\/([A-Za-z0-9-]+)/);
  if (post) {
    // Publications live on their own subdomain; keep whichever host served the
    // card so the link opens the same article on the same publication.
    return { externalId: post[1]!, canonicalUrl: `${url.origin}/p/${post[1]}`, kind: "article" };
  }
  const note = path.match(/^\/@([^/]+)\/note\/([A-Za-z0-9-]+)/);
  if (note) {
    return {
      externalId: note[2]!,
      canonicalUrl: `${ORIGIN.substack}/@${note[1]}/note/${note[2]}`,
      kind: "note",
    };
  }
  // The Substack home/reader mosaic links community notes as `/note/c-<id>`
  // (no @handle in the URL). It is a real note permalink of its own.
  const communityNote = path.match(/^\/note\/(c-[A-Za-z0-9-]+)/);
  if (communityNote) {
    return {
      externalId: communityNote[1]!,
      canonicalUrl: `${ORIGIN.substack}/note/${communityNote[1]}`,
      kind: "note",
    };
  }
  return null;
}

function blueskyPermalink(url: URL, path: string): ParsedPermalink | null {
  const post = path.match(/^\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/);
  if (post) {
    return {
      externalId: `${post[1]}/${post[2]}`,
      canonicalUrl: `${ORIGIN.bluesky}/profile/${post[1]}/post/${post[2]}`,
      kind: "post",
    };
  }
  return null;
}

function youtubePermalink(url: URL, path: string): ParsedPermalink | null {
  const watch = () => {
    const id = url.searchParams.get("v");
    if (!id || !/^[A-Za-z0-9_-]{6,}$/.test(id)) return null;
    return { externalId: id, canonicalUrl: `https://www.youtube.com/watch?v=${id}`, kind: "video" as const };
  };
  if (path === "/watch") return watch();
  const shorts = path.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
  if (shorts) {
    return { externalId: shorts[1]!, canonicalUrl: `https://www.youtube.com/watch?v=${shorts[1]}`, kind: "video" };
  }
  if (url.hostname.replace(/^www\./, "") === "youtu.be") {
    const id = path.replace(/^\//, "");
    if (/^[A-Za-z0-9_-]{6,}$/.test(id)) {
      return { externalId: id, canonicalUrl: `https://www.youtube.com/watch?v=${id}`, kind: "video" };
    }
  }
  return null;
}

function weiboPermalink(url: URL, path: string): ParsedPermalink | null {
  const isMobile = url.hostname.replace(/^www\./, "").endsWith("weibo.cn");
  // https://weibo.com/<uid>/<mid> — the id after the uid is the mid.
  // Logged-in cards often use the /u/<uid>/<mid> form.
  const status = path.match(/^\/(?:u\/)?(\d+)\/([A-Za-z0-9]+)$/);
  if (status && !isMobile) {
    return {
      externalId: status[2]!,
      canonicalUrl: `https://weibo.com/${status[1]}/${status[2]}`,
      kind: "post",
    };
  }
  // Share/mobile forms: /detail/<mid>, /status/<mid>, /tv/show/<fid>.
  const detail = path.match(/^\/(?:detail|status)\/([A-Za-z0-9]+)$/);
  if (detail) {
    return {
      externalId: detail[1]!,
      canonicalUrl: `https://weibo.com/detail/${detail[1]}`,
      kind: "post",
    };
  }
  const tv = path.match(/^\/tv\/show\/([A-Za-z0-9:_-]+)$/);
  if (tv) {
    return {
      externalId: tv[1]!,
      canonicalUrl: `https://weibo.com/tv/show/${tv[1]}`,
      kind: "video",
    };
  }
  const video = url.searchParams.get("fid");
  if (video) {
    return { externalId: video, canonicalUrl: `https://weibo.com/tv/show/${video}`, kind: "video" };
  }
  return null;
}

function zhihuPermalink(url: URL, path: string): ParsedPermalink | null {
  // Question answers carry both ids: /question/<qid>/answer/<aid>.
  const answer = path.match(/^\/question\/(\d+)\/answer\/(\d+)$/);
  if (answer) {
    return {
      externalId: answer[2]!,
      canonicalUrl: `https://www.zhihu.com/question/${answer[1]}/answer/${answer[2]}`,
      kind: "post",
    };
  }
  const shortAnswer = path.match(/^\/answer\/(\d+)$/);
  if (shortAnswer) {
    return { externalId: shortAnswer[1]!, canonicalUrl: `https://www.zhihu.com/answer/${shortAnswer[1]}`, kind: "post" };
  }
  // Zhihu columns/articles live on zhuanlan.zhihu.com/p/<id>.
  const article = path.match(/^\/p\/(\d+)$/);
  if (article) {
    return { externalId: article[1]!, canonicalUrl: `https://zhuanlan.zhihu.com/p/${article[1]}`, kind: "article" };
  }
  // A 想法 ("pin") is a short post; videos use /zvideo/<id>.
  const pin = path.match(/^\/pin\/(\d+)$/);
  if (pin) {
    return { externalId: pin[1]!, canonicalUrl: `https://www.zhihu.com/pin/${pin[1]}`, kind: "post" };
  }
  const zvideo = path.match(/^\/zvideo\/(\d+)$/);
  if (zvideo) {
    return { externalId: zvideo[1]!, canonicalUrl: `https://www.zhihu.com/zvideo/${zvideo[1]}`, kind: "video" };
  }
  return null;
}

function douyinPermalink(url: URL, path: string): ParsedPermalink | null {
  const video = path.match(/^\/video\/(\d+)$/);
  if (video) {
    return { externalId: video[1]!, canonicalUrl: `https://www.douyin.com/video/${video[1]}`, kind: "video" };
  }
  const note = path.match(/^\/note\/(\d+)$/);
  if (note) {
    return { externalId: note[1]!, canonicalUrl: `https://www.douyin.com/note/${note[1]}`, kind: "note" };
  }
  return null;
}

function redditPermalink(url: URL, path: string): ParsedPermalink | null {
  const post = path.match(/^\/r\/([^/]+)\/comments\/([a-z0-9]+)/i);
  if (post) {
    return {
      externalId: post[2]!,
      canonicalUrl: `${ORIGIN.reddit}/r/${post[1]}/comments/${post[2]}/`,
      kind: "post",
    };
  }
  return null;
}

function threadsPermalink(url: URL, path: string): ParsedPermalink | null {
  const post = path.match(/^\/@([^/]+)\/post\/([A-Za-z0-9_-]+)/);
  if (post) {
    return {
      externalId: post[2]!,
      canonicalUrl: `${ORIGIN.threads}/@${post[1]}/post/${post[2]}`,
      kind: "thread",
    };
  }
  const short = path.match(/^\/t\/([A-Za-z0-9_-]+)/);
  if (short) {
    return { externalId: short[1]!, canonicalUrl: `${ORIGIN.threads}/t/${short[1]}`, kind: "thread" };
  }
  return null;
}

/**
 * Turn any URL seen in a feed into a tracking-free, stable permalink.
 * Returns null when the URL does not identify a single post.
 */
export function parsePermalink(raw: string, platform: Platform): Permalink | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, ORIGIN[platform]);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!hostBelongsTo(platform, url.hostname)) return null;

  // "Full URL" fidelity: keep what the feed gave us (signed tokens, list
  // position, experiment params) for reopening the exact post.
  const observedUrl = url.href;

  // Drop tracking params before matching so path + query parsing is predictable.
  removeSearchParams(url, isTrackingParam);

  const path = url.pathname.replace(/\/+$/, "") || "/";

  let parsed: ParsedPermalink | null = null;
  if (platform === "facebook") parsed = fbPermalink(url, path);
  else if (platform === "instagram") parsed = igPermalink(url, path);
  else if (platform === "threads") parsed = threadsPermalink(url, path);
  else if (platform === "x") parsed = xPermalink(url, path);
  else if (platform === "xiaohongshu") parsed = xiaohongshuPermalink(url, path);
  else if (platform === "reddit") parsed = redditPermalink(url, path);
  else if (platform === "hackernews") parsed = hackernewsPermalink(url, path);
  else if (platform === "substack") parsed = substackPermalink(url, path);
  else if (platform === "bluesky") parsed = blueskyPermalink(url, path);
  else if (platform === "youtube") parsed = youtubePermalink(url, path);
  else if (platform === "weibo") parsed = weiboPermalink(url, path);
  else if (platform === "zhihu") parsed = zhihuPermalink(url, path);
  else if (platform === "douyin") parsed = douyinPermalink(url, path);
  return parsed ? { ...parsed, observedUrl } : null;
}

/**
 * Facebook permalinks arrive with short-lived signed query parameters
 * (`__cft__`, `__tn__`, `set`, …). Storing the canonical form keeps a post
 * reopenable after those signatures expire. Other platforms may need the
 * observed URL (e.g. Xiaohongshu's `xsec_token`), so this helper is
 * Facebook-only on purpose.
 */
export function canonicalFacebookUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return parsePermalink(raw, "facebook")?.canonicalUrl ?? null;
}

export function isPostHref(raw: string, platform: Platform): boolean {
  return parsePermalink(raw, platform) !== null;
}

export function makePostId(platform: Platform, externalId: string): string {
  return `${platform}:${externalId}`;
}

/**
 * When a feed card never exposes a permalink, fall back to a content-derived
 * id so the same card is still deduped across refreshes. These ids are marked
 * "derived" and are never presented as shareable links.
 */
export function derivedExternalId(
  platform: Platform,
  authorName: string,
  text: string,
  mediaUrls: string[],
): string {
  const normalized = text.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 500);
  const mediaKey = mediaUrls
    .map((url) => {
      try {
        return new URL(url).pathname;
      } catch {
        return url;
      }
    })
    .slice(0, 3)
    .join("|");
  return derivedId([platform, authorName.toLowerCase().trim(), normalized, mediaKey]);
}

export function canonicalHostFor(platform: Platform): string {
  return canonicalHost(platform);
}
