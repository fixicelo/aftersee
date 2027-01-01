import {
  authorIdFromHref,
  buildDraft,
  excludeMedia,
  genericText,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped, isAvatarMediaUrl } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, LinkPreview, MediaRef, PostDraft, QuotedRef, Surface } from "../../../types";
import { parseBlueskyDate, timeAnchorLabel } from "./time";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

interface BlueskyQuote {
  node: HTMLElement;
  ref: QuotedRef;
  media: MediaRef[];
  text: string;
}

const QUOTE_WRAPPER_SELECTOR = '[role="link"][aria-label^="Post by "]';

function quoteFlatLeaves(wrapper: HTMLElement): string[] {
  return Array.from(wrapper.querySelectorAll<HTMLElement>('div[dir="auto"], span[dir="auto"]'))
    .filter((node) => node.children.length === 0)
    .map((node) => normalizeWhitespace(node.textContent ?? ""));
}

/**
 * In non-English UIs the aria-label is translated (or missing), so matching
 * "Post by " cannot be the only way to find the wrapper. The same element
 * still has the shape: a non-anchor role=link card inside the item that
 * contains an avatar and a bare @handle leaf.
 */
function looksLikeQuoteWrapper(node: HTMLElement, element: HTMLElement): boolean {
  if (node === element) return false;
  if (node.closest(ITEM_SELECTOR) !== element) return false;
  if (node.closest('[data-testid="postText"]')) return false;
  if (node.querySelector(ITEM_SELECTOR)) return false;
  if (!node.querySelector("img")) return false;
  return quoteFlatLeaves(node).some(
    (line) => line.startsWith("@") && line.length > 1 && !/\s/.test(line),
  );
}

/**
 * Newer Bluesky clients wrap a quoted record in a `role="link"` container
 * labelled "Post by <handle>" instead of nesting a second feed item. Some
 * versions render the whole quoted card without a single `<a>` (no profile
 * links, no timestamp link), so the wrapper itself is the only reliable
 * marker that this is a quote.
 */
function quoteWrapperOf(element: HTMLElement): HTMLElement | null {
  for (const node of Array.from(element.querySelectorAll<HTMLElement>(QUOTE_WRAPPER_SELECTOR))) {
    if (node.closest(ITEM_SELECTOR) !== element) continue;
    return node;
  }
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>('[role="link"]:not(a):not([href])'),
  )) {
    if (looksLikeQuoteWrapper(node, element)) return node;
  }
  return null;
}

function quoteWrapperHandle(wrapper: HTMLElement): string {
  for (const line of quoteFlatLeaves(wrapper)) {
    if (line.startsWith("@") && line.length > 1 && !/\s/.test(line)) return line.slice(1);
  }
  const label = normalizeWhitespace(wrapper.getAttribute("aria-label") ?? "");
  const ownerMatch = label.match(/^Post by\s+(.+)$/i);
  if (ownerMatch) return ownerMatch[1]!.trim();
  const mention = label.match(/@([^\s@]+)/);
  return mention ? mention[1]!.replace(/[.,;:]+$/, "") : "";
}

/**
 * The anchor-less wrapper still renders the quoted author's name and handle
 * as adjacent `dir="auto"` leaves. Read the leaf before the "@handle" line;
 * the avatar is the first avatar image inside the wrapper.
 */
function quoteWrapperAuthor(wrapper: HTMLElement, handle: string): Author {
  const leaves = quoteFlatLeaves(wrapper);
  const handleLine = leaves.findIndex((line) => line.toLowerCase() === `@${handle.toLowerCase()}`);
  let name = handle;
  for (let index = handleLine - 1; index >= 0; index -= 1) {
    const line = leaves[index] ?? "";
    if (
      line.length === 0 ||
      line.startsWith("@") ||
      line.startsWith("·") ||
      line.startsWith("•") ||
      /^\d/.test(line)
    ) {
      continue;
    }
    name = line;
    break;
  }
  const avatar = Array.from(wrapper.querySelectorAll<HTMLImageElement>("img"))
    .map((img) => safeHttpUrl(img.currentSrc || img.src || img.getAttribute("src") || ""))
    .find((src): src is string => Boolean(src && AVATAR_MEDIA_URL.test(src)));
  return {
    name: name || handle || "Unknown",
    handle: handle || undefined,
    url: handle ? `https://bsky.app/profile/${handle}` : undefined,
    avatar,
    ...(handle.startsWith("did:") ? { id: handle } : {}),
  };
}

/**
 * Quote text has no `data-testid="postText"` and no `lang` in the wrapper
 * shape. Prefer the word-wrapped prose block, otherwise take the longest
 * `dir="auto"` leaf that is not the author/handle or a video timestamp.
 */
function quoteWrapperText(wrapper: HTMLElement, authorName: string, handle: string): string {
  const explicit = wrapper.querySelector<HTMLElement>(
    '[data-testid="postText"], div[lang][dir="auto"]',
  );
  if (explicit) return explicit.innerText.trim();
  const wordWrap = wrapper.querySelector<HTMLElement>("[data-word-wrap]");
  if (wordWrap) {
    const text = normalizeWhitespace(wordWrap.textContent ?? "");
    if (text) return text;
  }
  let best = "";
  for (const node of Array.from(wrapper.querySelectorAll<HTMLElement>('div[dir="auto"], span[dir="auto"]'))) {
    if (node.children.length > 0) continue;
    if (node.closest('[aria-label="Embedded video player"]')) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!text || text === authorName || text === `@${handle}` || text.startsWith("@")) continue;
    if (text.startsWith("·") || text.startsWith("•")) continue;
    if (/^\d+:\d+(?:\s*\/\s*\d+:\d+)?$/.test(text)) continue;
    if (text.length > best.length) best = text;
  }
  return best;
}

/**
 * The wrapper's timestamp is plain text (e.g. "· 14h"), but the app also puts
 * the full local date in `data-tooltip` ("<D Mon YYYY> at <time>").
 */
function quoteWrapperPosted(wrapper: HTMLElement): { label: string | null; at: number | null } {
  for (const node of Array.from(wrapper.querySelectorAll<HTMLElement>("[data-tooltip], [aria-label], time[datetime]"))) {
    if (node.closest('[aria-label="Embedded video player"]')) continue;
    const raw =
      node.getAttribute("data-tooltip") ??
      node.getAttribute("aria-label") ??
      node.getAttribute("datetime") ??
      "";
    const at = parseBlueskyDate(raw);
    if (at === null) continue;
    const label = timeAnchorLabel(node);
    return { label: label && parseBlueskyDate(label) === null ? label : null, at };
  }
  for (const node of Array.from(wrapper.querySelectorAll<HTMLElement>('div[dir="auto"], span[dir="auto"]'))) {
    const text = normalizeWhitespace(node.textContent ?? "");
    const relative = text.match(/^[·•]\s*(\d+\s*[smhdw])$/i);
    if (!relative) continue;
    return { label: relative[1] ?? null, at: parseRelativeTime(relative[1] ?? "") };
  }
  return { label: null, at: null };
}

export { QUOTE_WRAPPER_SELECTOR, quoteFlatLeaves, looksLikeQuoteWrapper, quoteWrapperOf, quoteWrapperHandle, quoteWrapperAuthor, quoteWrapperText, quoteWrapperPosted };
export type { BlueskyQuote };
