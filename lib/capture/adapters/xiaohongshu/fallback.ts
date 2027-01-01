import { findCardsByPermalinks } from "../../adapter";
import { parsePermalink } from "../../../canonical";
import { normalizeWhitespace } from "../../../text";

const LANDMARK_SELECTOR =
  "main, [role='main'], body, html, #app, #root, #react-root, nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']";
const NOISE_SELECTOR =
  '[class*="comment" i], [id*="comment" i], [data-testid*="comment" i], [class*="recommend" i], [class*="related" i], [class*="hover-preview" i], [class*="sidebar" i], [class*="login-modal" i], [class*="share-popup" i], [class*="download-attribution" i]';
const DETAIL_SELECTOR = "#noteContainer, .note-detail-mask, [class*='note-detail-mask']";

function fallbackShape(element: HTMLElement): boolean {
  if (element.matches(LANDMARK_SELECTOR)) return false;
  if (element.closest("nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']")) return false;
  if (element.closest(NOISE_SELECTOR) || element.matches(NOISE_SELECTOR)) return false;
  if (element.closest(DETAIL_SELECTOR)) return false;
  if (element.querySelector("section.note-item, .note-item")) return false;

  const anchors = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"));
  if (element.matches("a[href]")) anchors.unshift(element as HTMLAnchorElement);
  const own = anchors
    .map((anchor) => parsePermalink(anchor.href, "xiaohongshu"))
    .find((info) => info !== null && (info.kind === "note" || info.kind === "video"));
  if (!own) return false;
  if (!element.querySelector("img, video, picture")) return false;
  const hasAuthor =
    element.querySelector('a[href*="/user/profile/"], .author-wrapper, .author, [class*="author"]') !== null;
  if (!hasAuthor) return false;
  if (normalizeWhitespace(element.textContent ?? "").length < 8) return false;
  return true;
}

/** True only for the outermost note/live-shaped element on the climb path. */
export function isXiaohongshuFallbackCard(element: HTMLElement): boolean {
  if (!fallbackShape(element)) return false;
  const text = normalizeWhitespace(element.textContent ?? "");

  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("article, div, section, li, main"),
  )) {
    if (node === element || normalizeWhitespace(node.textContent ?? "") !== text) continue;
    if (fallbackShape(node)) return false;
  }
  return true;
}

/** Permalink-anchor fallback discovery for surfaces with no primary hit. */
export function xiaohongshuFallbackItems(root: ParentNode): HTMLElement[] {
  return findCardsByPermalinks(root, "xiaohongshu", {
    minHeight: 120,
    minText: 20,
    accept: isXiaohongshuFallbackCard,
  });
}
