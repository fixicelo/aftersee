import { findCardsByPermalinks } from "../../adapter";
import { parsePermalink } from "../../../canonical";
import { normalizeWhitespace } from "../../../text";
import { isAdElement } from "./ads";
import { attr } from "./shared";

/**
 * Comments and other reply UI can carry the same `/comments/<postId>/…` id as
 * the post itself. They must never be accepted as the post card.
 */
const REPLY_CONTAINER_SELECTOR =
  "shreddit-comment, [data-testid='comment'], [data-testid='comment-tree'], [role='comment'], blockquote";

/**
 * `<shreddit-post permalink="/r/…/comments/<id>/…">` keeps `permalink` even
 * when its tag/test id change. Search result units are different: they have
 * no permalink attribute, so accept them only through their post-title links
 * plus search-card chrome (counts/thumbnail/sdui wrapper).
 */
function ownPostShape(element: HTMLElement): boolean {
  const raw = attr(element, "permalink");
  if (raw) {
    const info = parsePermalink(raw, "reddit");
    if (info) return true;
  }
  if (
    !element.querySelector(
      "[data-testid='search-counter-row'], [data-testid='search_post_thumbnail'], [data-testid='sdui-post-unit']",
    )
  ) {
    return false;
  }
  return Array.from(
    element.querySelectorAll<HTMLAnchorElement>(
      "a[data-testid='post-title'], a[data-testid='post-title-text']",
    ),
  ).some((anchor) => parsePermalink(anchor.href, "reddit") !== null);
}

export function isRedditFallbackCard(element: HTMLElement): boolean {
  if (element.closest(REPLY_CONTAINER_SELECTOR)) return false;
  // Promoted cards are not posts even when they happen to link somewhere.
  if (isAdElement(element)) return false;
  if (!ownPostShape(element)) return false;
  const text = normalizeWhitespace(element.textContent ?? "");

  // Skip a layout wrapper that holds exactly one post-shaped child.
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("article, div, section, li, main"),
  )) {
    if (node === element || normalizeWhitespace(node.textContent ?? "") !== text) continue;
    if (ownPostShape(node)) return false;
  }

  return true;
}

/** Permalink-anchor fallback discovery for surfaces with no primary hit. */
export function redditFallbackItems(root: ParentNode): HTMLElement[] {
  return findCardsByPermalinks(root, "reddit", { accept: isRedditFallbackCard });
}
