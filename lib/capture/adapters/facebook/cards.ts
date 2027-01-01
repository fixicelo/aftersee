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
import {
  FRIEND_SUGGESTION_ACTION_RE,
  FRIEND_SUGGESTION_HEADER_RE,
  REPLY_LABELS,
  STORY_TRAY_TEXT_RE,
  escapeRegExp,
} from "../../../ui-vocab";
import { safeHttpUrl } from "../../../url";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import {
  rememberFacebookOpenedFrom,
  takeFacebookOpenedFrom,
} from "../../facebook-navigation";
import { fbPlausibleAuthor } from "./stats";

function audienceHandle(value: string | undefined): string {
  return (value ?? "").replace(/^@/, "").trim().toLowerCase();
}

function fbFollowerLink(url: URL, handles: Set<string>): boolean {
  if (!/(?:^|\.)facebook\.com$/i.test(url.hostname)) return false;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/profile.php") {
    const id = (url.searchParams.get("id") ?? "").trim().toLowerCase();
    const sk = (url.searchParams.get("sk") ?? "").trim().toLowerCase();
    return !!id && handles.has(id) && sk === "followers";
  }
  const segs = path.split("/").filter(Boolean);
  return (
    segs.length >= 2 &&
    handles.has(segs[0]!.toLowerCase()) &&
    segs[1]!.toLowerCase() === "followers"
  );
}

/**
 * Followers are only read where the page shows them for THIS author: a
 * `/handle/followers/` (or profile.php?sk=followers) link in the card or the
 * page's profile header, or the stat row on the author's own profile page
 * ("Example Brand <count> followers …"). Other accounts' counts are never attributed
 * to the author.
 */
function fbFollowers(
  element: HTMLElement,
  author: Author,
): { label: string; count?: number } | null {
  const handles = new Set<string>();
  const handle = audienceHandle(author.handle);
  if (handle) handles.add(handle);
  if (author.id) handles.add(author.id.trim().toLowerCase());
  if (handles.size === 0) return null;
  const doc = element.ownerDocument;
  for (const anchor of Array.from(
    doc.querySelectorAll<HTMLAnchorElement>('a[href*="followers"]'),
  )) {
    let url: URL;
    try {
      url = new URL(anchor.getAttribute("href") ?? "", "https://www.facebook.com");
    } catch {
      continue;
    }
    if (!fbFollowerLink(url, handles)) continue;
    const label =
      normalizeWhitespace(anchor.textContent || "") ||
      normalizeWhitespace(anchor.getAttribute("aria-label") ?? "");
    const parsed = parseFollowerLabel(label);
    if (parsed) return parsed;
  }

  const path = location.pathname.replace(/\/+$/, "") || "/";
  let ownProfile = false;
  if (path === "/profile.php") {
    const id = (new URLSearchParams(location.search).get("id") ?? "").trim().toLowerCase();
    ownProfile = !!id && handles.has(id);
  } else {
    const first = path.split("/").filter(Boolean)[0]?.toLowerCase();
    ownProfile = !!first && handles.has(first);
  }
  if (!ownProfile) return null;
  const main = doc.querySelector<HTMLElement>('[role="main"]') ?? doc.body;
  if (!main) return null;
  return parseFollowerLabel(normalizeWhitespace(main.textContent || ""));
}

function applyFbFollowers(element: HTMLElement, author: Author): void {
  const found = fbFollowers(element, author);
  if (!found) return;
  author.followersLabel = found.label;
  if (typeof found.count === "number") author.followers = found.count;
}

/**
 * Facebook wraps outbound links in an l.facebook.com/l.php?u=... redirect. The
 * `u` value is either the destination URL (url-encoded) or an opaque token
 * that can only be resolved by Facebook. Return the destination when the
 * value is a real http(s) URL, otherwise keep the redirect as-is.
 */
function fbOutboundDestination(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (!/(?:^|\.)(?:l|lm)\.facebook\.com$/.test(host) && host !== "l.messenger.com") return url;
    const target = parsed.searchParams.get("u");
    if (!target) return url;
    return safeHttpUrl(target) ?? url;
  } catch {
    return url;
  }
}

function fbOutboundUrl(element: HTMLElement): string | undefined {
  const urls = new Set<string>();
  // Link-preview cards use a nested/pressable anchor; a link written in the
  // post body (the "全文：https://..." case) is a plain anchor inside the
  // message block. Page-header CTAs also route through l.facebook.com and
  // are not a post's outbound link, so anchors elsewhere are ignored.
  for (const anchor of Array.from(
    element.querySelectorAll<HTMLAnchorElement>(
      'a[href*="l.facebook.com/l.php"], a[href*="lm.facebook.com/l.php"], a[href*="l.messenger.com/"]',
    ),
  )) {
    if (
      !anchor.closest(
        'object[type="nested/pressable"], div[data-ad-preview="message"], div[data-ad-comet-preview="message"]',
      )
    ) {
      continue;
    }
    const url = safeHttpUrl(anchor.getAttribute("href") ?? "");
    if (url) urls.add(fbOutboundDestination(url));
  }
  return urls.size === 1 ? [...urls][0] : undefined;
}

function fbGroupSourceUrl(element: HTMLElement): string | undefined {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    // A group link shared inside the post body is content, not the venue.
    if (anchor.closest(MESSAGE_SELECTOR)) continue;
    const url = fbAnchorUrl(anchor);
    if (!url) continue;
    const match = url.pathname.match(/^\/groups\/([^/]+)\/?$/);
    if (match) return `https://www.facebook.com/groups/${match[1]}/`;
  }
  return undefined;
}

const MESSAGE_SELECTOR =
  'div[data-ad-preview="message"], div[data-ad-comet-preview="message"], div[data-ad-rendering-role="story_message"]';
const CARD_SELECTOR =
  '[data-virtualized], [data-pagelet^="FeedUnit"], div[role="article"], div[aria-posinset]';

function pageTitle(): string | undefined {
  const title = normalizeWhitespace(document.title || "")
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/\s*[|·-]\s*Facebook.*$/i, "");
  // A profile tab's <title> is just "Facebook" (live <YYYY-MM-DD>, /example.user).
  // That is the platform name, not the profile/page name — do not let it
  // become the context.sourceName ("source: Facebook").
  if (/^facebook$/i.test(title)) return undefined;
  return title && title.length < 120 ? title : undefined;
}

/**
 * In recent layouts the desktop feed renders cards without `role="article"`; the
 * stable-ish marker is the virtualized unit wrapper. Placeholder articles
 * ("Loading...") are rendered too, so every candidate must look like content.
 */
function hasContent(element: HTMLElement): boolean {
  if (element.querySelector(MESSAGE_SELECTOR)) return true;
  // A real action bar ("Comment on X's post", "Actions for this post") proves
  // this is a post even when its words live inside the image and no message
  // container is rendered (image-first BusinessFocus cards).
  if (hasPostActions(element)) return true;
  const text = (element.innerText || "").trim();
  if (text.length >= 120) return true;
  return !!element.querySelector(
    'a[href*="/posts/"], a[href*="story_fbid"], a[href*="/reel/"], a[href*="/watch"], a[href*="/photo"]',
  );
}

/** A real post's own action bar ("Comment on X's post", "Actions for this post"). */
function hasPostActions(element: HTMLElement): boolean {
  return Array.from(element.querySelectorAll<HTMLElement>("[aria-label]")).some((node) => {
    const label = node.getAttribute("aria-label") ?? "";
    return (
      /^comment on\b/i.test(label) ||
      /^actions for this post\b/i.test(label) ||
      /^(?:react to|share) .*'s post\b/i.test(label) ||
      /^react with .* to .*'s post\b/i.test(label)
    );
  });
}

const FB_COMMENT_LABEL = DEFAULT_STAT_RULES.find((rule) => rule.field === "comments")!.label;
const FB_SHARE_LABEL = DEFAULT_STAT_RULES.find((rule) => rule.field === "shares")!.label;
const FB_REPLY_PREFIX = new RegExp(
  `^(?:${Array.from(new Set(REPLY_LABELS))
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|")})`,
  "iu",
);

function fbActionControls(element: HTMLElement): HTMLElement[] {
  return Array.from(element.querySelectorAll<HTMLElement>('button, [role="button"]'));
}

/**
 * The post-level Share action is labelled by Facebook itself in every UI
 * language (the shared `shares` vocabulary already carries those labels).
 * A comment row has Like / Reply only, so this is a language-independent
 * way to distinguish a post from a wrapper around a single comment.
 */
function hasShareControl(element: HTMLElement): boolean {
  return fbActionControls(element).some((button) => {
    const text = normalizeWhitespace(button.innerText || button.textContent || "");
    const aria = normalizeWhitespace(button.getAttribute("aria-label") ?? "");
    return FB_SHARE_LABEL.test(text) || FB_SHARE_LABEL.test(aria) || /^share\b/i.test(aria);
  });
}

/**
 * Facebook's current feed wraps comments in `div[data-virtualized="false"]`.
 * That wrapper carries no accessible label of its own; the localized
 * "Commentaire de …" / "Comentario de …" label lives on the nested
 * `role="article"`. Without checking the nested article, the wrapper passes
 * `isFeedCard` and is stored as a standalone post.
 */
function hasNestedCommentArticle(element: HTMLElement): boolean {
  return Array.from(
    element.querySelectorAll<HTMLElement>('[role="article"][aria-label]'),
  ).some((node) => FB_COMMENT_LABEL.test(normalizeWhitespace(node.getAttribute("aria-label") ?? "")));
}

function isCommentUnit(element: HTMLElement): boolean {
  if (element.querySelector(MESSAGE_SELECTOR)) return false;
  const label = `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("data-testid") ?? ""}`;
  if (FB_COMMENT_LABEL.test(label)) return true;
  const buttons = fbActionControls(element);
  const hasShare = hasShareControl(element);
  // A wrapper around one or more comment articles without the post's Share
  // action is a comment container, whatever language its UI is rendered in.
  if (!hasShare && !hasPostActions(element) && hasNestedCommentArticle(element)) return true;
  // Replay comments are `div[data-virtualized="false"]` wrappers around a
  // `[role="article"][aria-label="Comment by … 2 hours ago"]`. A post can also
  // contain a highlighted comment preview, so only treat a wrapper as a
  // comment when it does not carry the post's own action bar.
  const hasCommentByLabel = Array.from(element.querySelectorAll<HTMLElement>("[aria-label]")).some((node) =>
    /^comment by\b/i.test(node.getAttribute("aria-label") ?? ""),
  );
  if (hasCommentByLabel && !hasPostActions(element)) return true;
  // A post with expanded comments owns its own action bar: the post menu is
  // "Actions for this post by <author>" and the post actions carry the
  // author's name ("React with Like to <author>'s post"). Comments only get
  // Reply/Share buttons, so the reply check below must not reject the whole
  // card on a group post whose comments were expanded.
  if (hasPostActions(element) && hasPostAuthorActionLabel(element)) return false;
  // Group-feed post cards have no message container marker and still render a
  // "Reply" action next to "Share" and the post's own permalink. That action
  // bar belongs to the post, not to a comment.
  const hasPostPermalink = !!element.querySelector(
    'a[href*="/posts/"], a[href*="story_fbid"], a[href*="/permalink"]',
  );
  if (hasShare && hasPostPermalink) return false;
  const hasReplyLabel = buttons.some((button) =>
    FB_REPLY_PREFIX.test(
      `${(button.innerText || "").trim()} ${button.getAttribute("aria-label") ?? ""}`.trim(),
    ),
  );
  if (hasReplyLabel) return true;
  const hasReply = buttons.some((button) =>
    FB_REPLY_PREFIX.test((button.innerText || "").trim()),
  );
  return hasReply;
}

/** The post-level menu label that only the post header carries. */
function hasPostAuthorActionLabel(element: HTMLElement): boolean {
  return Array.from(element.querySelectorAll<HTMLElement>("[aria-label]")).some((node) =>
    /^actions for this post by\b/i.test(node.getAttribute("aria-label") ?? ""),
  );
}

function isStoryTray(element: HTMLElement): boolean {
  if (element.querySelector(MESSAGE_SELECTOR)) return false;
  // A post header wraps the author avatar in a `/stories/...` "view story"
  // link too. A card that owns a post action bar is a post, never a tray.
  if (hasPostActions(element)) return false;
  // The current message-less cards have several small avatars (author, reactors,
  // commenters) as well as a like+comment+share action bar. Counting avatars
  // alone then labels a real post a Story tray (live Spanish Facebook,
  // <YYYY-MM-DD>); the localized Share action proves it is a post.
  if (hasShareControl(element)) return false;
  if (element.querySelector('a[href*="/stories/"]')) return true;
  const text = (element.innerText || "").trim();
  if (STORY_TRAY_TEXT_RE.test(text)) return true;
  const avatars = Array.from(element.querySelectorAll("img")).filter(
    (image) => (image.width || 0) <= 80 && (image.height || 0) <= 80,
  ).length;
  return avatars >= 4;
}

/**
 * "People you may know" / 你可能認識的朋友 shelves are discovery modules, not
 * posts: they list several people, carry no post text, no permalink and their
 * only buttons are "Add friend"/"Remove suggestion". Capturing one stores
 * names and a "See all" link as if it were a post, so reject the module.
 */
const FB_SUGGESTION_HEADER = FRIEND_SUGGESTION_HEADER_RE;
const FB_SUGGESTION_ACTION = FRIEND_SUGGESTION_ACTION_RE;

/**
 * "People you may know" / 你可能認識的朋友 shelves are discovery modules, not
 * posts: they list several people, carry no post text and no permalink, and
 * their rows are "Add Friend <name>" / "Remove recommendation for <name>".
 * Capturing one stores names as if they were a post, so reject it.
 *
 * The current feed wraps the shelf in a virtualized unit that also carries a
 * neighbouring post's "Actions for this post" label, so an action bar is NOT
 * proof that this element is a post: only a message container or a permalink
 * is. Without those, two or more suggestion controls settle it.
 */
function isSuggestionModule(element: HTMLElement): boolean {
  if (element.querySelector(MESSAGE_SELECTOR)) return false;
  // A permalink proves the card is a post.
  if (
    element.querySelector(
      'a[href*="/posts/"], a[href*="story_fbid"], a[href*="pfbid"], a[href*="/permalink"], a[href*="/reel/"], a[href*="/watch"]',
    )
  ) {
    return false;
  }
  const leafText = (node: Element): string =>
    node.querySelector("*") ? "" : normalizeWhitespace(node.textContent ?? "");
  const hasHeader = Array.from(
    element.querySelectorAll<HTMLElement>("h1, h2, h3, h4, [role=heading], span, div"),
  ).some((node) => FB_SUGGESTION_HEADER.test(leafText(node)));
  if (hasHeader) return true;
  // Each suggestion row carries its own "Add Friend <name>" button and a
  // "Remove recommendation for <name>" entry; a post has neither.
  const suggestionControls = new Set<string>();
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>('button, [role="button"], [aria-label]'),
  )) {
    for (const value of [leafText(node), normalizeWhitespace(node.getAttribute("aria-label") ?? "")]) {
      const text = value.trim();
      if (text && FB_SUGGESTION_ACTION.test(text)) suggestionControls.add(text.toLowerCase());
    }
  }
  return suggestionControls.size >= 2;
}

/** Anchors that prove a unit is a real post (not a search/entity listing). */
const FB_POST_PERMALINK_ANCHOR =
  'a[href*="/posts/"], a[href*="story_fbid"], a[href*="pfbid"], a[href*="/permalink"], a[href*="/reel/"], a[href*="/watch"], a[href*="/photo"]';

/**
 * Search-result "Pages" / "People" / "Groups" modules are lists of entities,
 * not posts: no message container, no post action bar and no post permalink —
 * only profile links plus a link into Facebook search (`/search/pages/…`,
 * `/search?q=…`). Live <YYYY-MM-DD>: `/search/top?q=exampleorg` renders such a
 * "Pages" module as the first `[role=article]` rows; capturing it stored a
 * list of page names (no author, no URL) as if it were a post. The real post
 * rows follow it and keep their message/action bar/permalink anchors.
 */
function isDiscoveryModule(element: HTMLElement): boolean {
  if (element.querySelector(MESSAGE_SELECTOR)) return false;
  if (hasPostActions(element)) return false;
  if (element.querySelector(FB_POST_PERMALINK_ANCHOR)) return false;
  return !!element.querySelector('a[href*="/search/"], a[href*="/search?"]');
}

/**
 * A profile timeline loads its header, intro/highlights and first posts as
 * separate pieces. While that page is still settling, the permalink-anchor
 * fallback can climb past the actual post into a temporary wrapper that also
 * contains the profile header and its "Friends" highlights. That wrapper has
 * one post message, passes the composite-wrapper check, and is captured with
 * the cover photo and friends' avatars as the post's media (and with
 * "Friends" as sourceName because its heading link comes first).
 *
 * Profile navigation is page chrome, never part of a post: its tablist has
 * several profile tabs, and its "Friends"/"Photos" section heading links stay
 * on the current profile's subpaths. Reject a candidate that contains them.
 */
function isProfileTimelineShell(element: HTMLElement): boolean {
  const nav = element.querySelector<HTMLElement>('[role="tablist"]');
  if (nav && nav.querySelectorAll('[role="tab"]').length >= 2) return true;
  for (const heading of Array.from(
    element.querySelectorAll<HTMLAnchorElement>("h1 a[href], h2 a[href], h3 a[href], h4 a[href]"),
  )) {
    const url = fbAnchorUrl(heading);
    if (!url) continue;
    if (
      /^\/(?:[^/]+\/)?(?:friends|friends_all|photos|about|reels|videos|followers)\/?$/i.test(url.pathname) ||
      /^(?:friends|friends_all|photos|about|reels|videos|followers)$/i.test(url.searchParams.get("sk") ?? "")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The whole-feed wrapper Facebook inserts around an opened post dialog (or
 * briefly keeps after the dialog closes) can match the card selector: it
 * carries the dialog's message and action bar. Its media sweep then pulls in
 * the images of every neighbouring card — one record mixing several posts
 * (an earlier live report). A real post has one message container and one
 * action-bar author; a composite wrapper has more.
 *
 * A genuine shared post (live <YYYY-MM-DD>, /hashtag/exampleorg) is the exception:
 * it renders the sharer's caption and the original author's caption as two
 * message containers, but both action bars still name the sharer (one
 * post-author hint). The embedded original story brings its own author
 * header — a second, distinct author link (/examplegroup for the sharer,
 * /examplemedia for the original post). Two message bodies with only one
 * author link is a whole-feed wrapper repeating a single post's message
 * (r13 test: same author, no second header) and stays composite.
 */
function isCompositeFeedWrapper(element: HTMLElement): boolean {
  const messages = Array.from(element.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR));
  if (messages.length > 2) return true;
  if (postAuthorHintCounts(element).size > 1) return true;
  if (messages.length === 2) {
    // A single post can expose the same caption through both the localized
    // action marker (`data-ad-rendering-role="story_message"`) and the
    // `data-ad-preview="message"` container. Two identical copies are one
    // post, not a wrapper around two posts.
    const [first, second] = messages.map((node) => normalizeWhitespace(node.textContent ?? ""));
    if (first && first === second) return false;
    return distinctAuthorLinkCount(element) < 2;
  }
  return false;
}

/** Distinct non-reserved author profile links (e.g. /examplegroup, /examplemedia). */
function distinctAuthorLinkCount(element: HTMLElement): number {
  const owners = new Set<string>();
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    let path: string;
    try {
      path = new URL(anchor.href, location.href).pathname;
    } catch {
      continue;
    }
    if (path === "/" || !FB_AUTHOR_PATH.test(path) || FB_RESERVED_AUTHOR_PATH.test(path)) continue;
    owners.add(path.toLowerCase());
  }
  return owners.size;
}

function isFeedCard(element: HTMLElement): boolean {
  if (element.getAttribute("data-virtualized") === "true") return false;
  const rect = element.getBoundingClientRect?.();
  if (rect && rect.height > 0 && rect.height < 90) return false;
  if (isStoryTray(element)) return false;
  if (isCommentUnit(element)) return false;
  if (isSuggestionModule(element)) return false;
  if (isDiscoveryModule(element)) return false;
  if (isProfileTimelineShell(element)) return false;
  if (isCompositeFeedWrapper(element)) return false;
  return hasContent(element);
}

const FB_AUTHOR_PATH =
  /^\/(?:profile\.php|people\/[^/]+(?:\/\d+)?|pages\/[^/]+(?:\/\d+)?|groups\/[^/]+\/(?:user|members)\/[^/]+|[A-Za-z0-9_.-]+)\/?$/i;
const FB_RESERVED_AUTHOR_PATH =
  /^\/(?:home\.php|watch|reels?|photo|photos|share|sharer|login|help|policies|privacy|groups|events|marketplace|gaming|search|hashtag|permalink\.php|story\.php|l\.php|media|video|videos|comments?|notifications|messages|friends|settings|saved|stories|bookmarks|fundraisers|ads|business|developers|careers|legal|about|memories|feeds|pages|people|user)\/?$/i;

const POST_AUTHOR_HINT_PATTERNS = [
  /^React with .+? to (.+?)['’]s post$/i,
  /^React to (.+?)['’]s post$/i,
  /^Comment on (.+?)['’]s post(?:,|$)/i,
  /^Share (.+?)['’]s post(?:,|$)/i,
  /^(?:Actions for this post by|Hide post by) (.+)$/i,
];

/**
 * The post action bar names the post's author ("React with Like to Example Brand's
 * post"). This is the page's own authorisation, not a follower/commenter link
 * that happens to come first in the DOM.
 */
function postAuthorHintCounts(element: HTMLElement): Map<string, number> {
  const counts = new Map<string, number>();
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[aria-label]"))) {
    const label = normalizeWhitespace(node.getAttribute("aria-label") ?? "");
    if (!label || label.length > 160) continue;
    for (const pattern of POST_AUTHOR_HINT_PATTERNS) {
      const name = label.match(pattern)?.[1]?.trim();
      if (name && fbPlausibleAuthor(name)) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
        break;
      }
    }
  }
  return counts;
}

function postAuthorHint(element: HTMLElement): string | undefined {
  return [...postAuthorHintCounts(element).entries()].sort(
    (a, b) => b[1] - a[1] || b[0].length - a[0].length,
  )[0]?.[0];
}

function fbAnchorUrl(anchor: HTMLAnchorElement): URL | null {
  const raw = (anchor.getAttribute("href") ?? "").trim();
  // Query-only anchors resolve to the current page and are not profile links.
  if (!/^(?:\/|https?:\/\/)/i.test(raw) || raw === "#") return null;
  try {
    const url = new URL(raw, "https://www.facebook.com/");
    if (!/(?:^|\.)facebook\.com$/i.test(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

function fbAnchorName(anchor: HTMLAnchorElement): string {
  const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
  const first = text.split(/\n/).map((line) => line.trim()).find(Boolean) ?? "";
  const aria = normalizeWhitespace(anchor.getAttribute("aria-label") ?? "").replace(
    /\s*,\s*view story\s*$/i,
    "",
  );
  if (first && !/^online status\b/i.test(first)) return first;
  return aria || first;
}

/** A follower-context link ("A, B and C follow Page.") is not the post author. */
function isFollowContextAnchor(anchor: HTMLAnchorElement, root: HTMLElement): boolean {
  let node: HTMLElement | null = anchor.parentElement;
  for (let depth = 0; node && node !== root && depth < 5; depth += 1, node = node.parentElement) {
    const text = normalizeWhitespace(node.innerText || node.textContent || "");
    if (text.length < 10 || text.length > 260) continue;
    if (/\bfollowers?\b/i.test(text)) continue;
    if (/(?:^|[.!?]\s*)[^.!?]{0,160}\bfollow(?:s)?\s+[^.!?]{1,80}\./i.test(text)) return true;
    if (/^followed by\b/i.test(text)) return true;
  }
  return false;
}

function isInsideComment(anchor: Element, root: HTMLElement): boolean {
  for (let node: Element | null = anchor; node && node !== root; node = node.parentElement) {
    const label = node.getAttribute("aria-label") ?? "";
    if (/^(?:comment|reply) by\b/i.test(label)) return true;
    // The localized comment article ("Commentaire de …", "Comentario de …")
    // is still an article with the shared comment noun in its aria-label.
    if (node.getAttribute("role") === "article" && FB_COMMENT_LABEL.test(label)) return true;
  }
  return false;
}

interface FbAuthorCandidate {
  anchor: HTMLAnchorElement;
  url: URL;
  name: string;
  aria: string;
}

function fbAuthorCandidates(element: HTMLElement): FbAuthorCandidate[] {
  const out: FbAuthorCandidate[] = [];
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (anchor.getAttribute("aria-hidden") === "true") continue;
    if (isInsideComment(anchor, element)) continue;
    const url = fbAnchorUrl(anchor);
    if (!url) continue;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/" || !FB_AUTHOR_PATH.test(path) || FB_RESERVED_AUTHOR_PATH.test(path)) continue;
    const name = fbAnchorName(anchor);
    if (!name || !fbPlausibleAuthor(name)) continue;
    const aria = normalizeWhitespace(anchor.getAttribute("aria-label") ?? "").replace(
      /\s*,\s*view story\s*$/i,
      "",
    );
    out.push({ anchor, url, name, aria });
  }
  return out;
}

/** Facebook SVG avatars are `<svg role="img" aria-label="Name"><image href="…">`. */
function svgAvatarUrl(svg: Element | null | undefined): string | undefined {
  const image = svg?.querySelector("image");
  if (!image) return undefined;
  const href =
    image.getAttribute("xlink:href") ||
    image.getAttribute("href") ||
    image.getAttributeNS("http://www.w3.org/1999/xlink", "href") ||
    "";
  return usableAvatarUrl(href);
}

function avatarAriaName(value: string | null | undefined): string {
  return normalizeWhitespace(value ?? "")
    .replace(/\s*,\s*(?:view story|verified(?: account)?)\s*$/i, "")
    .trim()
    .toLowerCase();
}

function fbAuthorAvatar(element: HTMLElement, name: string, anchor?: HTMLAnchorElement): string | undefined {
  const imageUrl = (image: HTMLImageElement | null | undefined): string | undefined =>
    image
      ? usableAvatarUrl(image.currentSrc || image.src || image.getAttribute("src") || "")
      : undefined;
  if (anchor) {
    const own = imageUrl(anchor.querySelector<HTMLImageElement>("img"));
    if (own) return own;
    const ownSvg = svgAvatarUrl(anchor.querySelector('svg[role="img"]'));
    if (ownSvg) return ownSvg;
  }
  const lower = name.toLowerCase();
  // A post header wraps the page avatar in a "Name, view story" story link.
  const story = Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/stories/"]')).find(
    (node) => {
      const aria = normalizeWhitespace(node.getAttribute("aria-label") ?? "").toLowerCase();
      return aria === `${lower}, view story` || aria.startsWith(`${lower},`);
    },
  );
  const fromStory =
    imageUrl(story?.querySelector<HTMLImageElement>("img")) ??
    svgAvatarUrl(story?.querySelector('svg[role="img"]'));
  if (fromStory) return fromStory;
  const byAlt = Array.from(element.querySelectorAll<HTMLImageElement>("img")).find((image) => {
    const alt = normalizeWhitespace(image.getAttribute("alt") ?? "").toLowerCase();
    return (
      alt === lower ||
      alt === `${lower}'s profile picture` ||
      alt === `${lower} profile picture`
    );
  });
  const fromAlt = imageUrl(byAlt);
  if (fromAlt) return fromAlt;
  // The current header renders the author avatar as an SVG <image>; its
  // aria-label is the author name (sometimes "Name, view story" / "Name,
  // Verified"). Group icons and reactor avatars are role="none"/
  // aria-hidden, so only an accessible-name match counts.
  const wanted = new Set([avatarAriaName(name)]);
  const anchorAria = avatarAriaName(anchor?.getAttribute("aria-label"));
  if (anchorAria) wanted.add(anchorAria);
  const svg = Array.from(element.querySelectorAll<SVGSVGElement>('svg[role="img"]')).find((node) =>
    wanted.has(avatarAriaName(node.getAttribute("aria-label"))),
  );
  return svgAvatarUrl(svg);
}

/**
 * Logged-out group posts have no profile link in the header. Facebook still
 * names the author on the avatar's SVG and repeats exactly that name in the
 * adjacent role="button" header control, in every UI language. Neither the
 * attribute's wording nor the author's script is language-specific, so pair
 * the two instead of relying on English/Chinese action-bar labels.
 */
function fbAriaAvatarAuthor(
  element: HTMLElement,
): { name: string; avatar: string | undefined } | undefined {
  const visibleNames = new Set<string>();
  for (const node of Array.from(element.querySelectorAll<HTMLElement>('[role="button"], [dir="auto"]'))) {
    if (isInsideComment(node, element)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (text && text.length <= 80) visibleNames.add(text);
  }
  for (const svg of Array.from(element.querySelectorAll<SVGSVGElement>('svg[role="img"][aria-label]'))) {
    if (svg.closest(MESSAGE_SELECTOR)) continue;
    const name = normalizeWhitespace(svg.getAttribute("aria-label") ?? "");
    if (!name || !visibleNames.has(name) || !fbPlausibleAuthor(name)) continue;
    const avatar = svgAvatarUrl(svg);
    if (avatar) return { name, avatar };
  }
  return undefined;
}

/**
 * Resolve the post author from the post's own header: the author named by the
 * action bar first, then a profile/page anchor not belonging to a follower
 * context or a comment. Falls back to the hint name when the header anchor's
 * visible name differs from the page name (e.g. Example Org vs 01新聞).
 */
function facebookAuthor(element: HTMLElement): Author | null {
  const hint = postAuthorHint(element);
  const candidates = fbAuthorCandidates(element);
  const lower = (value: string) => value.trim().toLowerCase();
  const exact = hint
    ? candidates.find(
        (candidate) =>
          lower(candidate.name) === lower(hint) || lower(candidate.aria) === lower(hint),
      )
    : undefined;
  const chosen = exact ?? candidates.find((candidate) => !isFollowContextAnchor(candidate.anchor, element)) ?? candidates[0];
  // The header may show no anchor at all (logged-out current group feed). The
  // avatar/name pairing is localized and works with any script.
  const ariaAvatar = chosen ? undefined : fbAriaAvatarAuthor(element);
  const name = hint ?? chosen?.name ?? ariaAvatar?.name;
  if (!name || !fbPlausibleAuthor(name)) return null;

  const url = chosen?.url;
  let handle: string | undefined;
  let authorUrl: string | undefined;
  if (url) {
    const cleanPath = url.pathname.replace(/\/+$/, "") || "/";
    if (cleanPath === "/profile.php") {
      handle = url.searchParams.get("id")?.trim() || undefined;
      authorUrl = handle ? `https://www.facebook.com/profile.php?id=${handle}` : undefined;
    } else {
      authorUrl = `https://www.facebook.com${url.pathname}`;
      const vanity = cleanPath.match(/^\/([^/]+)$/)?.[1];
      if (vanity) {
        const decoded = decodeURIComponent(vanity);
        if (!/\.php$/i.test(decoded) && !FB_RESERVED_AUTHOR_PATH.test(`/${decoded}`)) handle = decoded;
      }
    }
  }
  return {
    name,
    handle,
    url: safeHttpUrl(authorUrl),
    avatar: fbAuthorAvatar(element, name, chosen?.anchor) ?? ariaAvatar?.avatar,
    id: authorIdFromHref("facebook", authorUrl),
  };
}

/**
 * The verified badge is a dialog-trigger button whose accessible name starts
 * with the page name ("<name>, Verified") and which contains a role=img SVG.
 * Read that structure and the name prefix; the suffix after the comma is
 * localized and is not matched as vocabulary.
 * Only trust a badge whose name is THIS post's author: commenters and
 * suggested pages can carry their own verified badges and must never verify
 * the author.
 */
function fbVerifiedAuthor(element: HTMLElement, name: string): boolean {
  const wanted = normalizeWhitespace(name).toLowerCase();
  if (!wanted) return false;
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>('[role="button"][aria-haspopup="dialog"]'),
  )) {
    if (isInsideComment(node, element)) continue;
    if (!node.querySelector('svg[role="img"]')) continue;
    const label = normalizeWhitespace(node.getAttribute("aria-label") ?? "").toLowerCase();
    if (!label.startsWith(`${wanted},`)) continue;
    const suffix = label.slice(wanted.length + 1).trim();
    // One trailing label only: a page named "A, B" must not verify author "A".
    if (!suffix || suffix.includes(",")) continue;
    return true;
  }
  return false;
}

const FB_AUDIENCE_TITLE = /^Shared with\s+(.+)$/i;
const FB_AUDIENCE_MAX_LENGTH = 40;

/**
 * The header meta row shows the privacy scope as an SVG title: "Shared with
 * Public" / "Shared with Public group". Store the audience phrase the page
 * shows without the "Shared with " prefix — "Public", "Public group" — which
 * reads naturally as `audience` and matches the validation cap (40 chars).
 */
function fbAudience(element: HTMLElement): string | undefined {
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[title]"))) {
    if (isInsideComment(node, element)) continue;
    const match = FB_AUDIENCE_TITLE.exec(normalizeWhitespace(node.getAttribute("title") ?? ""));
    if (!match) continue;
    const audience = normalizeWhitespace(match[1] ?? "");
    if (!audience || audience.length > FB_AUDIENCE_MAX_LENGTH) continue;
    return audience;
  }
  return undefined;
}


export { audienceHandle, fbFollowerLink, fbFollowers, applyFbFollowers, fbOutboundDestination, fbOutboundUrl, fbGroupSourceUrl, MESSAGE_SELECTOR, CARD_SELECTOR, pageTitle, hasContent, hasPostActions, isCommentUnit, hasPostAuthorActionLabel, isStoryTray, FB_SUGGESTION_HEADER, FB_SUGGESTION_ACTION, isSuggestionModule, isDiscoveryModule, isCompositeFeedWrapper, isFeedCard, FB_AUTHOR_PATH, FB_RESERVED_AUTHOR_PATH, POST_AUTHOR_HINT_PATTERNS, postAuthorHintCounts, postAuthorHint, fbAnchorUrl, fbAnchorName, isFollowContextAnchor, isInsideComment, fbAuthorCandidates, svgAvatarUrl, avatarAriaName, fbAuthorAvatar, facebookAuthor, fbVerifiedAuthor, FB_AUDIENCE_TITLE, FB_AUDIENCE_MAX_LENGTH, fbAudience, hasShareControl, hasNestedCommentArticle };
export type { FbAuthorCandidate };
