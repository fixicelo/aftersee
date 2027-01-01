import { findCardsByPermalinks, pickPermalink } from "../../adapter";
import { normalizeWhitespace } from "../../../text";

/**
 * Threads' primary markers are `article` / `div[data-pressable-container]`.
 * A changed card can still be recognized by its own post permalink, an author
 * profile link and the interaction bar — header/nav links have none of the
 * latter.
 */
const ACTION_SELECTOR = 'svg[role="img"] title, [role="button"] svg, button, [role="group"]';

function fallbackShape(element: HTMLElement): boolean {
  if (element.closest("blockquote")) return false;
  if (!pickPermalink(element, "threads")) return false;
  if (!element.querySelector('a[href*="/@"]')) return false;
  return element.querySelector(ACTION_SELECTOR) !== null;
}

/** True only for the outermost post-shaped element on the climb path. */
export function isThreadsFallbackCard(element: HTMLElement): boolean {
  if (!fallbackShape(element)) return false;
  const own = pickPermalink(element, "threads");
  if (!own) return false;
  const text = normalizeWhitespace(element.textContent ?? "");

  // Layout wrappers repeat the text of the one post-shaped child they hold.
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("article, div, section, li, main"),
  )) {
    if (node === element || !node.contains(own.anchor)) continue;
    if (normalizeWhitespace(node.textContent ?? "") !== text) continue;
    if (fallbackShape(node)) return false;
  }

  // Reject a quote/reply preview nested inside another post card: the outer
  // card's own permalink anchor is not inside any nested post shape. A
  // page/list wrapper instead picks its anchor from one of its child cards,
  // so real cards inside layouts stay eligible.
  for (let ancestor = element.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
    if (!(ancestor instanceof HTMLElement) || !fallbackShape(ancestor)) continue;
    const chosen = pickPermalink(ancestor, "threads")?.anchor;
    if (!chosen) continue;
    const nested = Array.from(ancestor.querySelectorAll<HTMLElement>("article, div, section, li, main")).filter(
      (node) => node !== ancestor && fallbackShape(node),
    );
    if (!nested.some((node) => node.contains(chosen))) return false;
  }

  return true;
}

/** Permalink-anchor fallback discovery for surfaces with no primary hit. */
export function threadsFallbackItems(root: ParentNode): HTMLElement[] {
  return findCardsByPermalinks(root, "threads", { accept: isThreadsFallbackCard });
}
