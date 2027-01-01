import { findCardsByPermalinks } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import { authorOf, hasStatusLink, inNestedQuote } from "./links";
import { PLAYER_MODAL_TEXT } from "./stats";

const BODY_SELECTOR =
  '[class*="_wbtext_"], [class*="_text_"], .wbpro-feed-content, .wbpro-quote-text, [class*="quoteText"], [node-type="feed_list_content"], [node-type="feed_list_content_full"]';
const LANDMARK_SELECTOR =
  "main, [role='main'], body, html, #app, #root, #react-root, nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']";
const NOISE_SELECTOR =
  '[class*="comment" i], [id*="comment" i], [data-testid*="comment" i], [class*="related" i], [class*="recommend" i], [class*="sidebar" i]';

function fallbackShape(element: HTMLElement): boolean {
  if (element.matches(LANDMARK_SELECTOR)) return false;
  if (element.closest("nav, header, footer, [role='banner'], [role='navigation'], [role='contentinfo']")) return false;
  if (element.closest(NOISE_SELECTOR) || element.matches(NOISE_SELECTOR)) return false;
  if (element.querySelector("article")) return false;
  if (!hasStatusLink(element)) return false;
  if (PLAYER_MODAL_TEXT.test(element.textContent ?? "")) return false;

  const body = Array.from(element.querySelectorAll<HTMLElement>(BODY_SELECTOR)).find(
    (node) => !inNestedQuote(node, element) && normalizeWhitespace(node.textContent ?? "").length > 0,
  );
  if (!body) return false;
  if (normalizeWhitespace(element.textContent ?? "").length < 20) return false;
  const author = authorOf(element, null);
  if (!author.name || author.name === "Unknown") return false;
  return true;
}

/** True only for the outermost status-shaped element on the climb path. */
export function isWeiboFallbackCard(element: HTMLElement): boolean {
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
export function weiboFallbackItems(root: ParentNode): HTMLElement[] {
  const cards = findCardsByPermalinks(root, "weibo", {
    accept: (card) => (root === card || root.contains(card)) && isWeiboFallbackCard(card),
  });
  const seen = new Set<HTMLElement>();
  const items: HTMLElement[] = [];
  for (const card of cards) {
    if (card !== root && card.querySelector("article")) continue;
    if (PLAYER_MODAL_TEXT.test(card.textContent ?? "")) continue;
    const article = card.closest<HTMLElement>("article");
    const item = article && root.contains(article) && hasStatusLink(article) ? article : card;
    if (seen.has(item)) continue;
    seen.add(item);
    items.push(item);
  }
  return items;
}
