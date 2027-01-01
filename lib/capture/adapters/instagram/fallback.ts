import { findCardsByPermalinks } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import { igProfileHandle, insideComment, parseIgAnchor } from "./author";

/**
 * Instagram's primary markers are `<article>` on the feed and the whole-tile
 * post anchor on Explore/profile grids. A changed card can still be recognized
 * by its own post permalink, an author profile link and media — navigation,
 * profile intros and comment rows have none of that combination.
 */
const LANDMARK_SELECTOR =
  "main, [role='main'], body, html, #app, #root, #react-root, #mount_0_0_bg, #mount_0_0, nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']";
const NOISE_SELECTOR =
  '[class*="comment" i], [id*="comment" i], [data-testid*="comment" i], [class*="related" i], [class*="recommend" i], [class*="sidebar" i]';

function fallbackShape(element: HTMLElement): boolean {
  if (element.matches(LANDMARK_SELECTOR)) return false;
  if (element.closest("nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']")) return false;
  if (element.closest(NOISE_SELECTOR) || element.matches(NOISE_SELECTOR)) return false;
  if (insideComment(element)) return false;
  if (element.querySelector("article")) return false;

  const anchors = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"));
  if (element.matches("a[href]")) anchors.unshift(element as HTMLAnchorElement);
  const own = anchors.map(parseIgAnchor).find((info) => info !== null);
  if (!own) return false;
  if (!anchors.some((anchor) => igProfileHandle(anchor) !== null)) return false;
  const text = normalizeWhitespace(element.textContent ?? "");
  if (text.length < 20) return false;
  // Detail pages can render a text-only caption card (no media in the card);
  // the post anchor + author anchor + caption text still identify it.
  const hasMedia = element.querySelector("img, video, picture") !== null;
  if (!hasMedia && !own.base) return false;
  return true;
}

/** True only for the outermost post-shaped element on the climb path. */
export function isInstagramFallbackCard(element: HTMLElement): boolean {
  if (!fallbackShape(element)) return false;
  const text = normalizeWhitespace(element.textContent ?? "");

  // A pure layout wrapper repeats the text of the one post-shaped child it
  // holds. Let the helper accept the card itself, never the wrapper.
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("article, div, section, li, main"),
  )) {
    if (node === element || normalizeWhitespace(node.textContent ?? "") !== text) continue;
    if (fallbackShape(node)) return false;
  }
  return true;
}

/** Permalink-anchor fallback discovery for surfaces with no primary hit. */
export function instagramFallbackItems(root: ParentNode): HTMLElement[] {
  return findCardsByPermalinks(root, "instagram", { accept: isInstagramFallbackCard });
}
