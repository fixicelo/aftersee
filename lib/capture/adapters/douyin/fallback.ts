import { findCardsByPermalinks } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import { permalinkOf } from "./links";
import { isLoginOnly } from "./pages/common";
import { CARD_SELECTOR, DETAIL_SELECTOR, FEED_SELECTOR } from "./shared";

const LANDMARK_SELECTOR =
  "main, [role='main'], body, html, #app, #root, #react-root, nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']";
const NOISE_SELECTOR =
  '[class*="comment-list" i], [class*="comment-item" i], [id*="comment-list" i], [class*="related-list" i], [class*="sidebar" i], [data-e2e="comment-list"], [data-e2e="comment-item"], [data-e2e="related-video"]';
const PRIMARY_SELECTOR = `${FEED_SELECTOR}, ${DETAIL_SELECTOR}, ${CARD_SELECTOR}`;
const EVIDENCE_SELECTOR =
  'a[href*="/user/"], [data-e2e="user-info"], [data-e2e="feed-video-nickname"], [data-e2e="video-desc"], [data-e2e="video-title"], [data-e2e*="count"], .video-title, .video-desc, [class*="author" i], [class*="nickname" i], [class*="desc" i], [class*="title" i]';

function hasCardEvidence(element: HTMLElement): boolean {
  if (element.querySelector(EVIDENCE_SELECTOR)) return true;
  return normalizeWhitespace(element.textContent ?? "").length >= 20;
}

function fallbackShape(element: HTMLElement): boolean {
  if (element.matches(LANDMARK_SELECTOR)) return false;
  if (element.closest("nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']")) return false;
  if (element.closest(NOISE_SELECTOR) || element.matches(NOISE_SELECTOR)) return false;
  if (element.querySelector(PRIMARY_SELECTOR)) return false;
  if (isLoginOnly(element)) return false;
  if (!permalinkOf(element)) return false;
  if (!element.querySelector("img, video, picture, canvas")) return false;
  if (normalizeWhitespace(element.textContent ?? "").length < 8) return false;
  return hasCardEvidence(element);
}

/** True only for the outermost post-shaped element on the climb path. */
export function isDouyinFallbackCard(element: HTMLElement): boolean {
  if (!fallbackShape(element)) return false;
  const own = permalinkOf(element);
  if (!own) return false;
  const text = normalizeWhitespace(element.textContent ?? "");

  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("article, div, section, li, main, a"),
  )) {
    if (node === element || normalizeWhitespace(node.textContent ?? "") !== text) continue;
    if (!fallbackShape(node)) continue;
    const nested = permalinkOf(node);
    if (!nested) continue;
    if (nested.externalId !== own.externalId) return false;
    if (hasCardEvidence(node)) return false;
    return false;
  }
  return true;
}

/** Permalink-anchor fallback discovery for surfaces with no primary hit. */
export function douyinFallbackItems(root: ParentNode): HTMLElement[] {
  return findCardsByPermalinks(root, "douyin", {
    minHeight: 160,
    minText: 8,
    accept: (card) => (root === card || root.contains(card)) && isDouyinFallbackCard(card),
  }).filter((item) => !isLoginOnly(item));
}
