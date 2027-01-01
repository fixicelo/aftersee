import { findCardsByPermalinks, pickPermalink } from "../../adapter";
import { normalizeWhitespace } from "../../../text";

/**
 * Bluesky cards carry `data-testid="feedItem-by-…"` / `postThreadItem-by-…`
 * normally. If that marker changes or disappears, the combination of a post
 * permalink, a profile link and the interaction buttons still identifies the
 * card; a profile header or navigation link does not.
 */
const QUOTE_WRAPPER_SELECTOR = '[role="link"][aria-label^="Post by "], [aria-label^="Post by "]';
const ACTION_SELECTOR = 'button[aria-label], [role="button"][aria-label], button';

function fallbackShape(element: HTMLElement): boolean {
  if (element.closest(QUOTE_WRAPPER_SELECTOR)) return false;
  if (!pickPermalink(element, "bluesky")) return false;
  if (!element.querySelector('a[href*="/profile/"]')) return false;
  return element.querySelector(ACTION_SELECTOR) !== null;
}

/** True only for the outermost post-shaped element on the climb path. */
export function isBlueskyFallbackCard(element: HTMLElement): boolean {
  if (!fallbackShape(element)) return false;
  const own = pickPermalink(element, "bluesky");
  if (!own) return false;
  const text = normalizeWhitespace(element.textContent ?? "");

  // Skip a wrapper that just encloses one post-shaped child with the same text.
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("article, div, section, li, main"),
  )) {
    if (node === element || !node.contains(own.anchor)) continue;
    if (normalizeWhitespace(node.textContent ?? "") !== text) continue;
    if (fallbackShape(node)) return false;
  }

  // Reject a quoted/reply post shape nested inside another post card. The
  // outer card's chosen permalink anchor is outside every nested post shape,
  // while a page/list wrapper's anchor lives inside one of its child cards.
  for (let ancestor = element.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
    if (!(ancestor instanceof HTMLElement) || !fallbackShape(ancestor)) continue;
    const chosen = pickPermalink(ancestor, "bluesky")?.anchor;
    if (!chosen) continue;
    const nested = Array.from(ancestor.querySelectorAll<HTMLElement>("article, div, section, li, main")).filter(
      (node) => node !== ancestor && fallbackShape(node),
    );
    if (!nested.some((node) => node.contains(chosen))) return false;
  }

  return true;
}

/** Permalink-anchor fallback discovery for surfaces with no primary hit. */
export function blueskyFallbackItems(root: ParentNode): HTMLElement[] {
  return findCardsByPermalinks(root, "bluesky", { accept: isBlueskyFallbackCard });
}
