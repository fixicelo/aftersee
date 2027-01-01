import {
  authorIdFromHref,
  buildDraft,
  findCardsByPermalinks,
  genericText,
  isPlausibleAuthor,
  parseCompactCount,
  pickAuthor,
  sourceContext,
  usableAvatarUrl,
  type PlatformAdapter,
  type StatField,
} from "../../adapter";
import { normalizeWhitespace, stripTruncation } from "../../../text";
import { extractMediaScoped, mediaDedupeKey } from "../../../media";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import { instagramShortcodeTime } from "../../id-time";
import type { MediaRef } from "../../../types";
import { audienceHandle } from "./time";
import { parsePermalink, type Permalink } from "../../../canonical";
import { detectAdSignals } from "../../flags";
import { parseFollowerLabel } from "../../../profiles";
import {
  AD_CTA_RE,
  AD_LABEL_RE,
  MORE_LABELS,
  TRANSLATION_LABELS,
  escapeRegExp,
} from "../../../ui-vocab";
import type { Author, PostDraft, PostStats, Surface } from "../../../types";

const IG_ORIGIN = "https://www.instagram.com";

const ITEM_SELECTOR = "article";
/** Soundtrack pages: `/reels/audio/<id>/` is shared by many reels, not a post. */
const AUDIO_PAGE = /^\/reels?\/audio(?:\/|$)/i;
/** A bare reels shelf has no post of its own; every anchor on it is a suggestion. */
const SHELF_PAGE = /^\/(?:explore\/)?reels?\/?$/i;
/** The Explore grid (and its hashtag pages): tiles are bare post anchors. */
const EXPLORE_PAGE = /^\/explore(?:\/|$)/i;
/** A single reel watch page: `/reel/<code>/` (or `/reels/<code>/`). */
const WATCH_PAGE = /^\/(?:(?:[^/]+)\/)?reels?\/([A-Za-z0-9_-]+)\/?$/i;
/** A single story viewer slide: `/stories/<username>/<numeric id>/`. */
const STORY_PAGE = /^\/stories\/[^/]+\/\d+\/?$/i;
/** A base post permalink with an optional username prefix and trailing slash. */
const BASE_POST_HREF = /^\/(?:([^/]+)\/)?(p|reels?|tv)\/([A-Za-z0-9_-]+)(?:\/(.*))?\/?$/i;
/** Any post-ish path, including comment/liked_by suffixes. */
const POST_PATH = /^\/(?:([^/]+)\/)?(p|reels?|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/i;
const RESERVED_CODES = new Set([
  "audio",
  "explore",
  "direct",
  "tags",
  "stories",
  "invite",
  "emoji",
  "web",
  "developer",
  "legal",
  "about",
  "accounts",
  "session",
  "challenge",
  "reel",
  "reels",
  "p",
  "tv",
]);
const RESERVED_PROFILE_SEGMENTS = new Set([
  "p",
  "reel",
  "reels",
  "explore",
  "direct",
  "stories",
  "accounts",
  "about",
  "developer",
  "legal",
  "tags",
  "audio",
  "tv",
  "web",
  "invite",
  "challenge",
  "session",
]);

/** True when `node` belongs to this card and not to a nested article. */
function owns(element: HTMLElement, node: Element): boolean {
  const owner = node.closest(ITEM_SELECTOR);
  return !owner || owner === element || !element.contains(owner);
}

interface IgPostRef {
  code: string;
  /** canonical form: "post" for `/p/`, "reel" for `/reel/` or `/reels/`, "video" for `/tv/`. */
  kind: "post" | "reel" | "video";
}

/** The canonical post kind of a permalink path tag. */
function postKindOf(tag: string): IgPostRef["kind"] {
  const lower = tag.toLowerCase();
  if (lower === "p") return "post";
  if (lower === "tv") return "video";
  return "reel";
}

/** The post/reel whose page we are on, even when a comment permalink is open. */
function currentPostRef(): IgPostRef | null {
  return postRefFromPath(location.pathname);
}

/** The post/reel/TV whose page a pathname is, even when a comment permalink is open. */
function postRefFromPath(pathname: string): IgPostRef | null {
  const m = POST_PATH.exec(pathname);
  if (!m) return null;
  const code = m[3] ?? "";
  if (!code || RESERVED_CODES.has(code.toLowerCase())) return null;
  return { code, kind: postKindOf(m[2] ?? "") };
}

interface IgAnchorInfo extends IgPostRef {
  anchor: HTMLAnchorElement;
  base: boolean;
  score: number;
}

/** Parse an anchor that points at the base permalink of a post/reel. */
function parseIgAnchor(anchor: HTMLAnchorElement): IgAnchorInfo | null {
  const href = anchor.getAttribute("href") ?? "";
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, IG_ORIGIN);
  } catch {
    return null;
  }
  if (!/(?:^|\.)instagram\.com$/i.test(url.hostname)) return null;
  const m = BASE_POST_HREF.exec(url.pathname);
  if (!m) return null;
  const code = m[3] ?? "";
  if (!code || RESERVED_CODES.has(code.toLowerCase())) return null;
  const rest = m[4] ?? "";
  const base = rest === "";
  if (!base) return null;
  const kind = postKindOf(m[2] ?? "");
  const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
  let score = 10;
  if (anchor.querySelector("time[datetime]")) score += 8;
  if (/ago\s*$/i.test(text) || /^\d+\s*[smhdwy]$/i.test(text)) score += 4;
  if (anchor.closest("h1")) score -= 20;
  return { anchor, code, kind, base, score };
}

/** Normalise the observed URL to the post's own permalink, never a comment URL. */
function buildIgPermalink(code: string, kind: IgPostRef["kind"], anchor: HTMLAnchorElement | null): Permalink | null {
  const tag = kind === "post" ? "p" : kind === "video" ? "tv" : "reel";
  const canonical = `https://www.instagram.com/${tag}/${code}/`;
  let observed = canonical;
  if (anchor) {
    try {
      const url = new URL(anchor.getAttribute("href") ?? "", IG_ORIGIN);
      if (/(?:^|\.)instagram\.com$/i.test(url.hostname)) {
        url.hash = "";
        url.pathname = `/${tag}/${code}/`;
        observed = url.toString();
      }
    } catch {
      observed = canonical;
    }
  }
  return parsePermalink(observed, "instagram") ?? parsePermalink(canonical, "instagram");
}

/**
 * Pick the post's own permalink. Comment permalinks (`/p/<code>/c/<id>/`),
 * `liked_by` and share/embed variants are not eligible. On a comment detail
 * page the post code still comes from the location, so the emitted URL is the
 * post's `/p/<code>/` (or `/reel/<code>/`), with the comment id only used to
 * find the right post.
 */
function pickIgPost(element: HTMLElement): Permalink | null {
  const current = currentPostRef();
  // An Explore tile is itself the post anchor; querySelectorAll below never
  // sees the element it is called on.
  if (element.matches("a[href]")) {
    const self = parseIgAnchor(element as HTMLAnchorElement);
    if (self && (!current || self.code === current.code)) {
      return buildIgPermalink(self.code, self.kind, element as HTMLAnchorElement);
    }
  }
  let best: IgAnchorInfo | null = null;
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (!owns(element, anchor)) continue;
    const info = parseIgAnchor(anchor);
    if (!info) continue;
    if (current && info.code !== current.code) continue;
    if (!best || info.score > best.score) best = info;
  }
  if (current) {
    return buildIgPermalink(current.code, current.kind, best?.anchor ?? null);
  }
  if (!best) return null;
  return buildIgPermalink(best.code, best.kind, best.anchor);
}

const IG_CHROME_NAMES = new Set([
  "home",
  "reels",
  "messages",
  "search",
  "notifications",
  "create",
  "profile",
  "explore",
  "more",
  "also from meta",
  "instagram",
  "meta",
  "suggested for you",
  "follow",
  "following",
  "see translation",
  "log in",
  "sign up",
  "about",
  "blog",
  "jobs",
  "help",
  "api",
  "privacy",
  "terms",
  "locations",
  "popular",
  "instagram lite",
  "audio is muted",
  "play button icon",
  "profile",
  "verified",
  // The nav shell's "Home" label + a nav container once combined into this
  // pseudo-author on reels pages; it is page chrome, not an account.
  "homehome",
]);

const IG_CHROME_WORDS = new Set(
  Array.from(IG_CHROME_NAMES).flatMap((name) => name.split(/\s+/).filter(Boolean)),
);

function isIgChromeName(name: string): boolean {
  const value = name.trim().toLowerCase().replace(/^@/, "");
  return !value || IG_CHROME_NAMES.has(value);
}

const COMMENT_LINK = /\/c\/[A-Za-z0-9_-]+/;

const IG_AD_LINE = AD_LABEL_RE;

/**
 * Instagram's sponsored feed cards are the one unlinked card shape: they only
 * carry the advertiser's profile and an ads redirect, never a `/p/<code>/`
 * link. The shared detector reads labelled spans; some layouts print "Ad" and
 * "Learn more" as plain caption lines instead, so look at the card's leading
 * text too. Restricting to the first 300 characters avoids flagging a caption
 * that mentions "ad" mid-sentence.
 */
function igAdSignals(element: HTMLElement): string[] {
  const signals = detectAdSignals(element);
  if (signals.length > 0) return signals;
  const lines = (element.innerText || element.textContent || "")
    .slice(0, 300)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const label = lines.find((line) => IG_AD_LINE.test(line));
  if (label) signals.push(label);
  return signals;
}

/**
 * A comment's own permalink (`/p/<code>/c/<id>/` — the "3 d" timestamp link
 * on a comment). Comments in the current detail drawer are plain <div> rows with
 * no <li>, no role and no aria-label, so they have to be recognized from this
 * link rather than from the list markup.
 */
const IG_COMMENT_PERMALINK = 'a[href*="/c/"]';
/**
 * The comment / story-reply field is the only visible text field on a post
 * drawer, story viewer or comment list. Its accessible label is localized
 * ("Add a comment…", "Reply to …", "Añade un comentario…"); Instagram also
 * mirrors each textarea in a hidden autosize helper (`aria-hidden`). Match the
 * DOM role instead of the label text.
 */
const IG_TEXT_FIELD =
  'textarea:not([aria-hidden="true"]), [contenteditable="true"][role="textbox"]';
const IG_COMMENT_FORM = IG_TEXT_FIELD;

/** A comment <li> is the one carrying the comment's own `/c/<id>/` link. */
function insideComment(node: Element): boolean {
  const li = node.closest("li");
  if (li && li.querySelector(IG_COMMENT_PERMALINK)) return true;
  const list = node.closest("ul");
  if (list && /\b_a9ym\b/.test(list.className) && node.closest("li")) return true;
  // Plain-div comment row: the nearest ancestor carrying a comment permalink
  // is the row itself (one link, no comment form). For the caption block the
  // same nearest ancestor is the whole post pane: it holds the "Add a
  // comment…" textarea and every comment permalink. A multi-comment list also
  // fails the single-link test, so a caption can never be mistaken for one.
  let container: Element | null = node.parentElement;
  while (container && container !== container.ownerDocument.body) {
    const links = container.querySelectorAll(IG_COMMENT_PERMALINK);
    if (links.length > 0) {
      if (links.length > 1) return false;
      // A single-comment detail page also has just one comment link in the
      // whole article, so "one link, no form" alone would swallow the post
      // header and the caption. The comment row must be a small row, not the
      // article/main container or anything that still holds the post's <h1>
      // or its comment list.
      if (container.matches("article, main, [role='main']")) return false;
      if (container.querySelector("h1")) return false;
      if (container.querySelector('ul li a[href*="/c/"]')) return false;
      return !container.querySelector(IG_COMMENT_FORM);
    }
    container = container.parentElement;
  }
  return false;
}

/**
 * Row roots for a plain-div comment list (the current detail drawer). Every
 * comment permalink points at its own comment, and a reply row can be nested
 * inside the parent's thread — so an outer container then holds several `/c/`
 * links and `insideComment`'s single-link test fails for the reply. Climb from
 * each comment link to the highest ancestor that still holds just this link
 * (no post heading, comment form, comment list, post media or the
 * post's own permalink), stopping before the card itself. Each comment/reply
 * gets its own root and a node under any root is a comment node. A nested
 * reply makes the parent's row hold several links, so the row climb alone
 * would stop at a narrow meta block and miss the parent's own attachment;
 * the lowest common ancestor of all comment links is then the comment thread
 * region, and is used too when it holds no post content.
 */
function igCommentRowRoots(
  element: HTMLElement,
  ownCode: string | null | undefined,
): Element[] {
  const links = Array.from(element.querySelectorAll(IG_COMMENT_PERMALINK));
  if (links.length === 0) return [];
  const roots = new Set<Element>();
  const holdsOwnPost = (node: Element): boolean =>
    Boolean(
      ownCode &&
        Array.from(node.querySelectorAll("a[href]")).some(
          (anchor) => parseIgAnchor(anchor as HTMLAnchorElement)?.code === ownCode,
        ),
    );
  const holdsPostContent = (node: Element): boolean =>
    node.matches("article, main, [role='main']") ||
    Boolean(node.querySelector("h1")) ||
    Boolean(node.querySelector(IG_COMMENT_FORM)) ||
    Boolean(node.querySelector("video")) ||
    holdsOwnPost(node);
  for (const link of links) {
    let root: Element | null = null;
    let node: Element | null = link.parentElement;
    while (node && node !== element && node !== node.ownerDocument.body) {
      if (holdsPostContent(node)) break;
      if (node.querySelector('ul li a[href*="/c/"]')) break;
      if (node.querySelectorAll(IG_COMMENT_PERMALINK).length !== 1) break;
      root = node;
      node = node.parentElement;
    }
    if (root) roots.add(root);
  }
  if (links.length > 1) {
    // Lowest common ancestor of every comment permalink = the thread list.
    const chain: Element[] = [];
    let node: Element | null = links[0]!;
    while (node && node !== element.parentElement) {
      chain.push(node);
      node = node.parentElement;
    }
    let lca: Element | null = null;
    for (const link of links) {
      let found: Element | null = null;
      let current: Element | null = link;
      while (current && !chain.includes(current)) current = current.parentElement;
      found = current;
      if (!found) {
        lca = null;
        break;
      }
      // `chain` runs from the link up to the card, so a larger index is a
      // higher (more common) ancestor: keep the highest one found.
      if (!lca || chain.indexOf(found) > chain.indexOf(lca)) lca = found;
    }
    if (lca && lca !== element && !holdsPostContent(lca)) roots.add(lca);
  }
  return Array.from(roots);
}

/** Post media inside a comment/reply row, including nested replies. */
function insideCommentMedia(node: Element, roots: Element[]): boolean {
  if (roots.some((root) => root.contains(node))) return true;
  // Comment markup: a comment <li> (with its permalink) or rows in the
  // old `_a9ym` comment list, which `insideComment` already recognizes.
  const li = node.closest("li");
  if (li && li.querySelector(IG_COMMENT_PERMALINK)) return true;
  const list = node.closest("ul");
  return Boolean(list && /\b_a9ym\b/.test(list.className) && node.closest("li"));
}

/** Only the profile-shaped `/username/` or `/username/reels/` anchors. */
function igProfileHandle(anchor: HTMLAnchorElement): { handle: string; href: string } | null {
  const raw = anchor.getAttribute("href") ?? "";
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, IG_ORIGIN);
  } catch {
    return null;
  }
  if (!/(?:^|\.)instagram\.com$/i.test(url.hostname)) return null;
  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length < 1 || segs.length > 2) return null;
  const handle = segs[0] ?? "";
  if (!handle || RESERVED_PROFILE_SEGMENTS.has(handle.toLowerCase())) return null;
  if (segs.length === 2 && !/^(?:reels?|tagged|followers|following|channel)$/i.test(segs[1] ?? "")) return null;
  if (!/^[A-Za-z0-9._]{2,30}$/.test(handle)) return null;
  return { handle, href: url.href };
}

/**
 * Instagram renders an account's verification mark as an SVG whose accessible
 * label (and `<title>`) is "Verified". Because `<title>` is part of
 * `textContent`/Range text even though it is not painted, byline comparisons
 * need to exclude the badge explicitly.
 */
/**
 * The verification mark's geometry is the same in every UI language: its
 * 40×40 SVG path starts with the same badge outline. `aria-label`/`<title>` is
 * localized, so the path is the primary signal and the English words remain a
 * fallback for other badge variants.
 */
const IG_VERIFIED_BADGE_PATH = /^M19\.998\s+3\.094\b/;

function isIgVerifiedBadge(node: Element): boolean {
  if (/^verified$/i.test(normalizeWhitespace(node.getAttribute("aria-label") ?? ""))) return true;
  if (node.tagName.toLowerCase() !== "svg") return false;
  for (const path of Array.from(node.querySelectorAll("path"))) {
    if (IG_VERIFIED_BADGE_PATH.test((path.getAttribute("d") ?? "").trim())) return true;
  }
  for (const child of Array.from(node.children)) {
    if (
      child.tagName.toLowerCase() === "title" &&
      /^verified$/i.test(normalizeWhitespace(child.textContent ?? ""))
    ) {
      return true;
    }
  }
  return false;
}

/** `textContent` with verification badges removed at any depth. */
function igTextWithoutVerifiedBadges(root: Node): string {
  if (root.nodeType === Node.TEXT_NODE) return root.textContent ?? "";
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return "";
  if (root.nodeType === Node.ELEMENT_NODE) {
    if (isIgVerifiedBadge(root as Element)) return "";
    if ((root as Element).tagName.toLowerCase() === "title") {
      const owner = (root as Element).parentElement;
      if (/^verified$/i.test(normalizeWhitespace(root.textContent ?? ""))) return "";
      if (owner && isIgVerifiedBadge(owner)) return "";
    }
  }
  let text = "";
  for (const child of Array.from(root.childNodes)) text += igTextWithoutVerifiedBadges(child);
  return text;
}

/**
 * True when `anchor` carries its own verification badge or is immediately
 * followed by one in the same identity cluster. Scoping by document order and
 * refusing a badge that sits past a different profile link keeps a collab
 * partner's (or commenter's) badge from verifying the primary author.
 */
function igVerifiedNearAnchor(element: HTMLElement, anchor: HTMLAnchorElement): boolean {
  const own = audienceHandle(igProfileHandle(anchor)?.handle);
  if (!own) return false;
  const profileAnchors = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(
    (other) => owns(element, other) && !insideComment(other) && igProfileHandle(other) !== null,
  );
  const badges = Array.from(element.querySelectorAll<Element>("[aria-label], svg")).filter(
    (node) => owns(element, node) && !insideComment(node) && isIgVerifiedBadge(node),
  );
  for (const badge of badges) {
    if (anchor.contains(badge)) return true;
    if (!(anchor.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const separatedByOtherAccount = profileAnchors.some((other) => {
      if (other === anchor) return false;
      if (audienceHandle(igProfileHandle(other)?.handle) === own) return false;
      return Boolean(
        (anchor.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) &&
          (other.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
    });
    if (separatedByOtherAccount) continue;
    const range = element.ownerDocument.createRange();
    range.setStartAfter(anchor);
    range.setEndBefore(badge);
    const between = normalizeWhitespace(igTextWithoutVerifiedBadges(range.cloneContents())).replace(
      /[\s\u200b\u200c\u200d\ufeff•·|]/g,
      "",
    );
    if (!between) return true;
    // Avatar-only anchor on a post detail page: there is no <header>, the
    // avatar link is picked first, and the account's own name link sits
    // between it and the badge. "between" is then exactly the account's name
    // (handle or alt-derived), never another account's — accept that only.
    const altName = normalizeWhitespace(anchor.querySelector("img")?.getAttribute("alt") ?? "")
      .replace(/['’]s profile (?:picture|photo).*$/i, "")
      .replace(/^@/, "")
      .trim();
    const ownLabels = [own, audienceHandle(altName), audienceHandle(anchor.getAttribute("aria-label") ?? "")]
      .map((label) => label.replace(/[\s\u200b\u200c\u200d\ufeff•·|]/g, ""))
      .filter(Boolean);
    if (ownLabels.includes(between.toLowerCase())) return true;
  }
  return false;
}

function authorFromIgAnchor(
  anchor: HTMLAnchorElement,
  options: { allowHandleName?: boolean } = {},
  element?: HTMLElement,
): Author | null {
  const profile = igProfileHandle(anchor);
  if (!profile) return null;
  const { handle, href } = profile;
  let name = normalizeWhitespace(anchor.innerText || igTextWithoutVerifiedBadges(anchor) || "")
    .replace(/^@/, "")
    .trim();
  const image = anchor.querySelector("img");
  const alt = image?.getAttribute("alt") ?? "";
  if (!name) name = alt.replace(/['’]s profile (?:picture|photo).*$/i, "").trim();
  if (!name || isIgChromeName(name)) return null;
  const handleName = handle.toLowerCase() === name.toLowerCase().replace(/^@/, "").trim();
  if (!isPlausibleAuthor(name) && !(options.allowHandleName && handleName)) return null;
  if (!handleName && !isPlausibleAuthor(name)) return null;
  const avatar = usableAvatarUrl(image?.getAttribute("src") || image?.currentSrc || null);
  const author: Author = {
    name,
    handle,
    url: `https://www.instagram.com/${handle}/`,
    avatar,
    id: authorIdFromHref("instagram", href),
  };
  if (element && igVerifiedNearAnchor(element, anchor)) author.verified = true;
  return author;
}

/**
 * Instagram's author is the post header's profile link (name or avatar-only),
 * the reel overlay's `/user/reels/` link, or an avatar anchor outside comments
 * and the caption. Comment authors and caption mention/hashtag links are never
 * eligible, so a comment permalink can no longer turn `msmelloouk` into the
 * post author.
 */
function igAuthorFromDom(element: HTMLElement): Author {
  const anchors = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]")).filter((anchor) => {
    if (!owns(element, anchor)) return false;
    if (anchor.closest("h1")) return false;
    if (anchor.closest("nav")) return false;
    if (insideComment(anchor)) return false;
    return true;
  });
  // 1. Post header (avatar/name anchors).
  for (const anchor of anchors) {
    if (!anchor.closest("header")) continue;
    const author = authorFromIgAnchor(anchor, { allowHandleName: true }, element);
    if (author) return author;
  }
  // 2. Reel overlay: `/username/reels/` with the name or "username reels" aria-label.
  for (const anchor of anchors) {
    const raw = anchor.getAttribute("href") ?? "";
    if (!/^\/[^/]+\/reels?\/?$/i.test(raw) && !/^https?:\/\/(?:www\.)?instagram\.com\/[^/]+\/reels?\/?$/i.test(raw)) continue;
    let name = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
    if (!name) {
      const aria = anchor.getAttribute("aria-label") ?? "";
      name = aria.replace(/\s+reels?$/i, "").trim();
    }
    if (!name) continue;
    const author = authorFromIgAnchor(anchor, { allowHandleName: true }, element);
    if (author) return author;
  }
  // 3. Avatar anchors (alt "<handle>'s profile picture") outside chrome.
  for (const anchor of anchors) {
    const alt = anchor.querySelector("img")?.getAttribute("alt") ?? "";
    if (!/profile (?:picture|photo)/i.test(alt)) continue;
    const author = authorFromIgAnchor(anchor, { allowHandleName: true }, element);
    if (author) return author;
  }
  // 4. Feed DOMs: a role=link profile anchor outside header/comment/caption.
  for (const anchor of anchors) {
    if (anchor.getAttribute("role") !== "link") continue;
    const author = authorFromIgAnchor(anchor, { allowHandleName: true }, element);
    if (author) return author;
  }
  return { name: "Unknown" };
}

/**
 * Feed cards render the author's profile picture beside the name link as a
 * sibling `<span role="link"><img alt="<handle>'s profile picture"></span>`.
 * The name anchor carries no image, so the avatar is matched back by the
 * handle (or display name) in the profile-picture alt text. Collab cards have
 * several such images; the alt keeps each one attributed to its own author.
 */
function igAuthor(element: HTMLElement): Author {
  const author = igAuthorFromDom(element);
  if (author.avatar || author.name === "Unknown") return author;
  const names = new Set(
    [author.handle, author.name]
      .map((name) => (name ?? "").replace(/^@/, "").trim().toLowerCase())
      .filter(Boolean),
  );
  if (names.size === 0) return author;
  for (const image of Array.from(element.querySelectorAll<HTMLImageElement>("img"))) {
    if (!owns(element, image)) continue;
    if (insideComment(image)) continue;
    const alt = normalizeWhitespace(image.getAttribute("alt") ?? "");
    const match = /^(.+?)['’]s profile (?:picture|photo)\b/i.exec(alt);
    if (!match) continue;
    if (!names.has((match[1] ?? "").replace(/^@/, "").trim().toLowerCase())) continue;
    const avatar = usableAvatarUrl(image.getAttribute("src") || image.currentSrc || null);
    if (avatar) return { ...author, avatar };
  }
  return author;
}

const IG_LEAD_AD = AD_LABEL_RE;
const IG_LEAD_CTA = AD_CTA_RE;
function igLabelAlternatives(labels: readonly string[]): string {
  return Array.from(new Set(labels))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
}
const IG_TRAILING_CHROME = new RegExp(
  `^(?:no comments yet\\.?|start the conversation\\.?|be the first to comment\\.?|log in to like or comment\\.?|suggested for you|follow|following|(?:${igLabelAlternatives([...MORE_LABELS, ...TRANSLATION_LABELS])}))$`,
  "iu",
);
const IG_COUNT_ONLY = /^\d[\d.,]*\s*(?:[KkMmBb]|千|萬|万)?$/;


export { owns, currentPostRef, postRefFromPath, parseIgAnchor, buildIgPermalink, pickIgPost, IG_CHROME_NAMES, IG_CHROME_WORDS, isIgChromeName, COMMENT_LINK, IG_AD_LINE, igAdSignals, IG_COMMENT_PERMALINK, IG_TEXT_FIELD, IG_COMMENT_FORM, insideComment, igCommentRowRoots, insideCommentMedia, igProfileHandle, IG_VERIFIED_BADGE_PATH, isIgVerifiedBadge, igTextWithoutVerifiedBadges, igVerifiedNearAnchor, authorFromIgAnchor, igAuthorFromDom, igAuthor, IG_LEAD_AD, IG_LEAD_CTA, IG_TRAILING_CHROME, IG_COUNT_ONLY };
export type { IgPostRef, IgAnchorInfo };
