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
import { insideComment, owns, parseIgAnchor } from "./author";
import { IG_TIME_TOKEN, escapeRegExpText, isIgCaptionHeader } from "./caption";
import { parsePermalink, type Permalink } from "../../../canonical";
import { detectAdSignals } from "../../flags";
import { parseFollowerLabel } from "../../../profiles";
import { EDITED_MARKERS, EDITED_TOKEN_RE, isEditedLabelText } from "../../../ui-vocab";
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
const BASE_POST_HREF = /^\/(?:([^/]+)\/)?(p|reels?)\/([A-Za-z0-9_-]+)(?:\/(.*))?\/?$/i;
/** Any post-ish path, including comment/liked_by suffixes. */
const POST_PATH = /^\/(?:([^/]+)\/)?(p|reels?)\/([A-Za-z0-9_-]+)(?:\/|$)/i;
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

const AGO_LABEL = /^(\d+)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo|months?|y|yrs?|years?)\s*(?:ago)?$/i;

function agoLabelToTime(raw: string): number | null {
  const m = AGO_LABEL.exec(raw.trim());
  if (!m) return null;
  const amount = Number(m[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  const multiplier = unit.startsWith("s")
    ? 1000
    : unit.startsWith("mo")
      ? 30 * 24 * 60 * 60 * 1000
      : unit.startsWith("m")
        ? 60 * 1000
        : unit.startsWith("h")
          ? 60 * 60 * 1000
          : unit.startsWith("d")
            ? 24 * 60 * 60 * 1000
            : unit.startsWith("w")
              ? 7 * 24 * 60 * 60 * 1000
              : 365 * 24 * 60 * 60 * 1000;
  return Date.now() - amount * multiplier;
}

/**
 * Post time must come from the post's own permalink/time, never the first
 * comment's `<time>` (comments can be newer than the post).
 */
function igPosted(element: HTMLElement, code: string): { label: string | null; at: number | null } {
  const times = Array.from(element.querySelectorAll<HTMLTimeElement>("time[datetime]")).filter((node) =>
    owns(element, node),
  );
  const isOwnTime = (time: Element): boolean => {
    const anchor = time.closest("a[href]") as HTMLAnchorElement | null;
    if (!anchor) return false;
    const info = parseIgAnchor(anchor);
    return Boolean(info && info.code === code);
  };
  const take = (time: Element, label: string | null): { label: string | null; at: number | null } => {
    const at = Date.parse(time.getAttribute("datetime") ?? "");
    return { at: Number.isFinite(at) ? at : null, label: label && label.length <= 30 ? label : null };
  };
  const own = times.find(isOwnTime);
  if (own) {
    const anchor = own.closest("a") as HTMLAnchorElement | null;
    const anchorText = normalizeWhitespace(anchor?.innerText || anchor?.textContent || "");
    const timeText = normalizeWhitespace(own.textContent || "");
    const label = timeText || anchorText || null;
    return take(own, label);
  }
  const nonComment = times.find((time) => !insideComment(time));
  if (nonComment) {
    const label = normalizeWhitespace(nonComment.textContent || "") || null;
    return take(nonComment, label);
  }
  // Feed layouts that expose the relative label as a span inside the post link.
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (!owns(element, anchor)) continue;
    const info = parseIgAnchor(anchor);
    if (!info || info.code !== code) continue;
    const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
    if (text && text.length <= 30) {
      const at = agoLabelToTime(text);
      if (at !== null) return { label: text, at };
      if (/^\d+\s*[smhdwy]$/i.test(text)) return { label: text, at: agoLabelToTime(text) };
    }
    for (const span of Array.from(anchor.querySelectorAll("span"))) {
      const label = normalizeWhitespace(span.textContent || "");
      if (!/^\d+\s*(?:s|m|h|d|w|y)$/i.test(label)) continue;
      const at = agoLabelToTime(label);
      if (at !== null) return { label, at };
    }
  }
  // Last resort, also language-independent: the shortcode itself encodes the
  // media's creation time. The visible label is unknown, so only `at` is set.
  const fromCode = instagramShortcodeTime(code);
  return fromCode === null ? { label: null, at: null } : { label: null, at: fromCode };
}

const DOM_LANG_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** Only a real BCP-47-ish tag (the same shape validate.ts accepts). */
function domLangTag(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const tag = raw.trim().replace(/_/g, "-");
  return tag.length <= 35 && DOM_LANG_TAG.test(tag) ? tag : undefined;
}

/** Nearest `lang` on the node's ancestor chain (ends at <html>). */
function nearestDomLang(node: Element | null | undefined): string | undefined {
  let current: Element | null = node ?? null;
  while (current) {
    const tag = domLangTag(current.getAttribute("lang"));
    if (tag) return tag;
    current = current.parentElement;
  }
  return undefined;
}

/**
 * The caption node's own `lang` (or a `lang` on a descendant) wins over the
 * page's `<html lang>`: the page language is often the UI locale, not the
 * post's.
 */
function igLangTag(node: HTMLElement | null, fallback: HTMLElement): string | undefined {
  if (node) {
    const own = domLangTag(node.getAttribute("lang"));
    if (own) return own;
    const inner = node.querySelector("[lang]");
    const innerTag = inner ? domLangTag(inner.getAttribute("lang")) : undefined;
    if (innerTag) return innerTag;
  }
  return nearestDomLang(node ?? fallback);
}

/**
 * "Edited" is a label in the post header next to the timestamp; detail
 * drawers sometimes flatten it into the header text ("Author Verified Edited
 * • 3 d"). Only header-shaped nodes count, so a caption that happens to say
 * "Edited" can never set the flag.
 */
function igEdited(element: HTMLElement, author: Author, postedLabel: string | null): boolean {
  if (postedLabel && EDITED_TOKEN_RE.test(postedLabel)) return true;

  const time = Array.from(element.querySelectorAll<HTMLTimeElement>("time")).find(
    (node) => owns(element, node) && !insideComment(node),
  );
  if (time) {
    let node: Element | null = time;
    for (let depth = 0; depth < 6 && node && node !== element; depth += 1) {
      const text = normalizeWhitespace(node.textContent || "");
      if (text.length > 70) break;
      if (EDITED_TOKEN_RE.test(text) && isIgCaptionHeader(text, author)) return true;
      node = node.parentElement;
    }
  }

  // A plain "Edited" label (some locales) inside the header block.
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("span, div"))) {
    if (node.children.length > 0) continue;
    if (insideComment(node)) continue;
    if (node.closest("h1")) continue;
    const text = normalizeWhitespace(node.textContent || "");
    if (!isEditedLabelText(text)) continue;
    const header = node.parentElement?.parentElement ?? node.parentElement;
    const headerText = normalizeWhitespace(header?.textContent || "");
    if (headerText.length <= 70 && isIgCaptionHeader(headerText, author)) return true;
  }

  // Accessibility labels on a badge ("Edited 2h ago").
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[aria-label], [title]"))) {
    if (insideComment(node)) continue;
    const label = normalizeWhitespace(node.getAttribute("aria-label") ?? node.getAttribute("title") ?? "");
    if (!label || label.length > 80) continue;
    if (
      EDITED_TOKEN_RE.test(label) &&
      (isEditedLabelText(label) || new RegExp(IG_TIME_TOKEN, "i").test(label))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Detail drawers flatten the header into the caption block ("Author Edited •
 * 3 d <caption>"). The header was split out of the text, so read the edited
 * marker from that leading header only — never from the caption body.
 */
function igCaptionEdited(node: HTMLElement | null, author: Author): boolean {
  if (!node) return false;
  for (const child of Array.from(node.querySelectorAll<HTMLElement>("span, div"))) {
    const text = normalizeWhitespace(child.textContent || "");
    if (text.length > 70) continue;
    if (!EDITED_TOKEN_RE.test(text)) continue;
    if (isIgCaptionHeader(text, author)) return true;
  }
  const flat = normalizeWhitespace(node.textContent || "");
  const names = Array.from(
    new Set(
      [author.name, author.handle]
        .map((name) => normalizeWhitespace(name ?? "").replace(/^@/, ""))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)
        .map(escapeRegExpText),
    ),
  );
  if (names.length === 0) return false;
  const editedWords = [...EDITED_MARKERS]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExpText)
    .join("|");
  const leading = new RegExp(
    `^(?:${names.join("|")})\\s*(?:Verified)?\\s*(?:${editedWords})\\s*(?:[•·]\\s*)?${IG_TIME_TOKEN}`,
    "i",
  );
  return leading.test(flat);
}

function audienceHandle(value: string | undefined): string {
  return (value ?? "").replace(/^@/, "").trim().toLowerCase();
}

function igFollowerLink(url: URL, handle: string): boolean {
  if (!/(?:^|\.)instagram\.com$/i.test(url.hostname)) return false;
  const segs = url.pathname.split("/").filter(Boolean);
  return segs.length >= 2 && segs[0]!.toLowerCase() === handle && segs[1]!.toLowerCase() === "followers";
}

/**
 * Followers are only read where the page actually shows them for THIS
 * author: a `/handle/followers/` link (feed card hover card or profile
 * header), or the stat row of the author's own profile page. Other accounts'
 * counts in the feed are never attributed to the post author.
 */
function igFollowers(
  element: HTMLElement,
  author: Author,
): { label: string; count?: number } | null {
  const handle = audienceHandle(author.handle);
  if (!handle) return null;
  const doc = element.ownerDocument;
  for (const anchor of Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href*="followers"]'))) {
    let url: URL;
    try {
      url = new URL(anchor.getAttribute("href") ?? "", IG_ORIGIN);
    } catch {
      continue;
    }
    if (!igFollowerLink(url, handle)) continue;
    const label =
      normalizeWhitespace(anchor.textContent || "") ||
      normalizeWhitespace(anchor.getAttribute("aria-label") ?? "");
    const parsed = parseFollowerLabel(label);
    if (parsed) return parsed;
  }
  // The profile header's stat row ("<count> followers") on the author's own page.
  const firstSeg = location.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  if (firstSeg !== handle) return null;
  const main = doc.querySelector<HTMLElement>("main") ?? doc.body;
  if (!main) return null;
  return parseFollowerLabel(normalizeWhitespace(main.textContent || ""));
}

function applyIgFollowers(element: HTMLElement, author: Author): void {
  const found = igFollowers(element, author);
  if (!found) return;
  author.followersLabel = found.label;
  if (typeof found.count === "number") author.followers = found.count;
}

/**
 * Find the single reel watch card: climb from the first video player while the
 * ancestor still holds exactly one reel author and one player. Climbing higher
 * would swallow the "Suggested for you" feed (and its nav shell).
 */
/**
 * Count players in a subtree. A player is anchored by its <video> element
 * (language-neutral) when one exists, otherwise by its role=group wrapper
 * whose accessible name is localized. Counting both in one sum would
 * double-count live reels, where the controls and the <video> are siblings
 * inside the player frame.
 */

export { AGO_LABEL, agoLabelToTime, igPosted, DOM_LANG_TAG, domLangTag, nearestDomLang, igLangTag, igEdited, igCaptionEdited, audienceHandle, igFollowerLink, igFollowers, applyIgFollowers };
