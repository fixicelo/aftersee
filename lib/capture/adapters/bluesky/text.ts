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
import { ownerPostAnchors } from "./time";
import { labelText } from "./shared";
import { quoteWrapperOf } from "./quote";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;
// Thread detail pages drop `data-testid="postText"` and `lang` and render the
// prose in a plain word-wrapped block. Home/profile post text carries both.
const WORD_WRAP_TEXT_SELECTOR = 'div[dir="auto"][data-word-wrap], span[dir="auto"][data-word-wrap]';

/**
 * Pick the prose block this item owns. On a thread page the focused post and
 * its replies have no `data-testid="postText"` / `lang`; falling through to
 * `genericText` swept in the author line, timestamp and counters. A quote
 * card is a `role="link"` wrapper inside the item and also has word-wrapped
 * text, so its block must not be read as the outer author's words.
 */
function postTextOf(element: HTMLElement, authorName: string): string {
  const isItem = element.matches(ITEM_SELECTOR);
  const quoteWrapper = isItem ? quoteWrapperOf(element) : null;
  const owned = (node: HTMLElement): boolean =>
    !isItem ||
    (node.closest(ITEM_SELECTOR) === element && !(quoteWrapper && quoteWrapper.contains(node)));

  for (const selector of [
    '[data-testid="postText"]',
    'div[lang][dir="auto"]',
    WORD_WRAP_TEXT_SELECTOR,
  ]) {
    const node = Array.from(element.querySelectorAll<HTMLElement>(selector)).find(owned);
    if (!node) continue;
    const text = node.innerText.trim();
    if (text) return text;
  }
  return genericText(element, authorName);
}

/** Drop the quoted post's lines from the outer author's own words. */
function withoutQuotedLines(text: string, quotedText: string, quotedName?: string): string {
  if (!quotedText) return text;
  const quoted = new Set(quotedText.split("\n").map((line) => normalizeWhitespace(line)));
  return text
    .split("\n")
    .map((line) => normalizeWhitespace(line))
    .filter((line) => line && !quoted.has(line) && line !== quotedName)
    .join("\n");
}

/**
 * A post can declare its language on the text node itself (or on a wrapper
 * added by a client). Look only inside this feed item: <html lang> is the
 * Bluesky UI locale, not what the author wrote.
 */
function langOf(element: HTMLElement): string | undefined {
  const valid = (raw: string | null | undefined): string | undefined => {
    const tag = (raw ?? "").trim().replace(/_/g, "-");
    return tag.length > 0 && tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
  };
  const primary = element.querySelector<HTMLElement>('[data-testid="postText"]');
  let textNode: HTMLElement | null = primary && primary.closest(ITEM_SELECTOR) === element ? primary : null;
  if (!textNode) {
    textNode =
      Array.from(element.querySelectorAll<HTMLElement>('div[lang][dir="auto"]')).find(
        (node) => node.closest(ITEM_SELECTOR) === element,
      ) ?? null;
  }
  if (!textNode) return undefined;
  for (let node: HTMLElement | null = textNode; node && element.contains(node); node = node.parentElement) {
    const tag = valid(node.getAttribute("lang"));
    if (tag) return tag;
  }
  return undefined;
}

/**
 * "Edited" is shown next to the post timestamp or in an explicitly marked
 * metadata pill. Ignore the post text (a post mentioning edits is not edited)
 * and a quoted card's own indicator.
 */
function editedOf(element: HTMLElement): boolean {
  const edited = /\bedited\b/i;
  for (const anchor of ownerPostAnchors(element)) {
    if (edited.test(labelText(anchor.getAttribute("aria-label"))) || edited.test(labelText(anchor.textContent))) {
      return true;
    }
  }
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(
      '[data-testid*="edited" i], [aria-label*="edited" i], [title*="edited" i]',
    ),
  )) {
    if (node.closest(ITEM_SELECTOR) !== element) continue;
    if (node.closest('[data-testid="postText"]')) continue;
    return true;
  }
  return false;
}

export { postTextOf, withoutQuotedLines, langOf, editedOf };
