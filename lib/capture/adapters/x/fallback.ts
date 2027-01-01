import { findCardsByPermalinks } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import { hasOwnStatus, ownStatus, primaryHandle } from "./shared";

/**
 * The alternate/current marker classes (`article`, `data-testid="tweet"`,
 * `role="article"`) have disappeared, but the card still has its own status
 * link, its author and an action bar. These are the post-level anchors a
 * fallback candidate must show — profile/nav links alone never qualify.
 */
const ACTION_SELECTOR =
  '[role="group"], [data-testid="reply"], [data-testid="retweet"], [data-testid="like"], [data-testid="bookmark"]';
/** Quote containers are not posts. The markup family is the same one the
 * header/timestamp helpers skip when choosing a card's own permalink. */
const QUOTE_CONTAINER_SELECTOR =
  '[data-testid="quoteTweet"], blockquote, [data-slot="embedded-tweet-frame"], div[role="link"], div[role="button"]';

function fallbackShape(element: HTMLElement): boolean {
  if (element.closest(QUOTE_CONTAINER_SELECTOR)) return false;
  if (!hasOwnStatus(element)) return false;
  if (!primaryHandle(element)) return false;
  return element.querySelector(ACTION_SELECTOR) !== null;
}

/**
 * True only for a top-most post card: not a wrapper that merely repeats one
 * child card, not an inner quote/comment, and not ordinary navigation (which
 * has no own status + action bar).
 */
export function isXFallbackCard(element: HTMLElement): boolean {
  if (!fallbackShape(element)) return false;
  const own = ownStatus(element);
  if (!own) return false;
  const text = normalizeWhitespace(element.textContent ?? "");

  // A pure layout wrapper has exactly the same text as a post-shaped child
  // that contains this status anchor. Let the helper accept the card itself.
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("article, div, section, li, main"),
  )) {
    if (node === element || !node.contains(own.anchor)) continue;
    if (normalizeWhitespace(node.textContent ?? "") !== text) continue;
    if (fallbackShape(node)) return false;
  }

  // An inner quote/reply shape can sit inside an outer post card even when
  // the wrapper has lost its semantic markers. The outer card's own status
  // anchor is outside every nested post shape; a list/page wrapper's chosen
  // anchor instead lives inside one of its child cards.
  for (let ancestor = element.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
    if (!(ancestor instanceof HTMLElement) || !fallbackShape(ancestor)) continue;
    const chosen = ownStatus(ancestor)?.anchor;
    if (!chosen) continue;
    const nested = Array.from(ancestor.querySelectorAll<HTMLElement>("article, div, section, li, main")).filter(
      (node) => node !== ancestor && fallbackShape(node),
    );
    if (!nested.some((node) => node.contains(chosen))) return false;
  }

  return true;
}

/** Permalink-anchor fallback discovery for surfaces with no primary hit. */
export function xFallbackItems(root: ParentNode): HTMLElement[] {
  return findCardsByPermalinks(root, "x", { accept: isXFallbackCard });
}
