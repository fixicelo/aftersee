import {
  authorIdFromHref,
  buildDraft,
  DEFAULT_STAT_RULES,
  findCardsByPermalinks,
  genericText,
  isPlausibleAuthor,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import { parsePermalink } from "../../../canonical";
import { extractMediaScoped, firstPoster } from "../../../media";
import { parseFollowerLabel } from "../../../profiles";
import { safeHttpUrl } from "../../../url";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import {
  rememberFacebookOpenedFrom,
  takeFacebookOpenedFrom,
} from "../../facebook-navigation";
import { CARD_SELECTOR, MESSAGE_SELECTOR, avatarAriaName, hasPostActions, isInsideComment } from "./shared";

// Facebook hides the real number in a "See who reacted to this" summary row
// rendered as plain count cells: [reactions, comments, shares, ...]. The
// per-reaction aria-labels ("Like: N people") only cover one reaction type,
// so the summary total must win over statsFromVisible's label scan.
const FB_NON_PROFILE_SEGMENTS = new Set([
  "home", "home.php", "watch", "watch.php", "reel", "reels", "explore", "search", "search.php", "saved",
  "groups", "group", "marketplace", "gaming", "friends", "friendrequests", "messages", "notifications",
  "bookmarks", "events", "pages", "page", "ads", "adsmanager", "settings", "help", "login", "login.php",
  "recover", "privacy", "policies", "legal", "live", "video", "videos", "photo", "photo.php", "permalink.php",
  "story", "story.php", "share", "sharer", "sharer.php", "dialog", "plugins", "business", "creator", "meta",
  "memories", "feeds", "latest", "stories", "fundraisers", "offers", "jobs", "hashtag", "people", "profile.php",
  "games", "instantgames", "weather", "watchparty", "dating", "notes", "pokes", "requests", "about", "terms",
  "developers", "static", "account", "accounts", "security", "devices", "download", "mobile", "support",
  "android", "ios", "close_friends", "crisis", "charity", "donate", "greeting", "community",
]);

function fbProfileSurfacePath(pathname: string): boolean {
  if (pathname === "/profile.php" || pathname === "/profile.php/") return true;
  if (/^\/people\/[^/]+\/?$/.test(pathname) || /^\/people\/[^/]+\/\d+\/?$/.test(pathname)) return true;
  if (/^\/pages\/[^/]+/.test(pathname)) return true;
  const segment = pathname.match(/^\/([^/]+)\/?$/)?.[1]?.toLowerCase();
  return Boolean(segment && !FB_NON_PROFILE_SEGMENTS.has(segment));
}

/**
 * A post permalink can open as a modal over the feed it came from. Feed cards
 * behind that modal are not the permalink's post. When a sized dialog is
 * present on a /posts/ or /permalink/ URL, only the dialog's content belongs
 * to the surface; cards outside it are background.
 */
/**
 * A current profile intro card wraps the avatar photo link
 * (`/photo/?fbid=…&set=a.…&__tn__=…`, aria-label = the name, with an inner
 * `<svg role="img" aria-label=name>`) and the friend/action row. It has no
 * post message, no post action bar and no post permalink — only the avatar's
 * photo link. Without this check `findCardsByPermalinks` climbs from that
 * avatar anchor to the card and saves it as an Unknown author's post, with the
 * avatar photo as its permalink and the profile intro as its text.
 *
 * Reject that candidate. Post-level evidence (message container, action bar,
 * permalink) keeps a real timeline post; the profile-surface URL alone is
 * never used to drop one.
 */
function fbIsProfileIntroCard(element: HTMLElement): boolean {
  if (!fbProfileSurfacePath(location.pathname)) return false;
  if (element.querySelector(MESSAGE_SELECTOR) || hasPostActions(element)) return false;
  if (
    element.querySelector(
      'a[href*="/posts/"], a[href*="story_fbid"], a[href*="pfbid"], a[href*="/permalink"], a[href*="/reel/"], a[href*="/watch"]',
    )
  ) {
    return false;
  }
  return Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/photo/"]')).some((anchor) => {
    const label = avatarAriaName(anchor.getAttribute("aria-label"));
    if (!label) return false;
    const svg = anchor.querySelector('svg[role="img"]');
    return Boolean(svg) && avatarAriaName(svg?.getAttribute("aria-label")) === label;
  });
}

function fbOutsidePermalinkDialog(element: Element): boolean {
  if (!/\/(?:posts|permalink)\//.test(location.pathname)) return false;
  const open = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find((dialog) => {
    const rect = dialog.getBoundingClientRect?.();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  });
  return Boolean(open && !open.contains(element));
}

/**
 * A current home-feed video card carries no anchor to its own permalink: its
 * visible anchors are the author page, hashtags, comment actions and story
 * rings. Facebook does, however, keep the video's real id in the
 * `data-video-id` member of the card's player container. Opening the same
 * card's permalink uses `/reel/<that id>/`.
 *
 * Only use an id owned by this exact card: nested cards (shared posts,
 * comment video players) must not lend their permalink to the outer post.
 */
function fbDataVideoIdPermalink(element: HTMLElement) {
  const nodes = Array.from(element.querySelectorAll<HTMLElement>("[data-video-id]"));
  if (element.hasAttribute("data-video-id")) nodes.unshift(element);
  for (const node of nodes) {
    const id = (node.getAttribute("data-video-id") ?? "").trim();
    if (!/^\d{5,25}$/.test(id)) continue;
    if (isInsideComment(node, element)) continue;
    const owner = node.closest<HTMLElement>(CARD_SELECTOR);
    if (owner && owner !== element && element.contains(owner)) continue;
    const permalink = parsePermalink(`https://www.facebook.com/reel/${id}/`, "facebook");
    if (permalink) return permalink;
  }
  return null;
}


export { FB_NON_PROFILE_SEGMENTS, fbProfileSurfacePath, fbIsProfileIntroCard, fbOutsidePermalinkDialog, fbDataVideoIdPermalink };
export type {  };
