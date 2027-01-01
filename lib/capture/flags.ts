import type { Platform, Surface } from "../types";
import { AD_LABELS, AD_LABEL_RE, escapeRegExp } from "../ui-vocab";

/**
 * Ad labels are small, localised, and deliberately easy to miss. They live in
 * the card header, never in the caption, so only short leaf labels in the top
 * third of a card are trusted. There is no manual correction, so lean towards
 * trusting a clear label rather than missing it.
 */
const LABEL = AD_LABEL_RE;
const ARIA_AD_WORDS = AD_LABELS.filter((label) => /[a-z]/i.test(label) ? label.length >= 4 : label.length >= 2);
const ARIA_AD_RE = new RegExp(
  `(?<![\\p{L}\\p{M}])(?:${ARIA_AD_WORDS.slice().sort((a, b) => b.length - a.length).map(escapeRegExp).join("|")})(?![\\p{L}\\p{M}])`,
  "iu",
);
/**
 * `data-ad-preview="message"` is *not* a signal: Facebook puts it on ordinary
 * post bodies too. Only explicit labels and platform ad wrappers count.
 */
const MARKERS = [
  '[data-testid="placementTracking"]',
];

function topArea(element: HTMLElement, node: Element): boolean {
  const card = element.getBoundingClientRect?.();
  const rect = node.getBoundingClientRect?.();
  if (!card || !rect || card.height <= 0) return true; // not laid out
  return rect.top - card.top <= card.height * 0.45;
}

export function detectAdSignals(element: HTMLElement): string[] {
  const signals: string[] = [];

  for (const selector of MARKERS) {
    if (element.matches(selector) || element.querySelector(selector)) {
      signals.push("sponsored markup");
      break;
    }
  }
  if (!signals.includes("sponsored markup")) {
    for (const node of element.querySelectorAll<HTMLElement>("[aria-label]")) {
      const label = (node.getAttribute("aria-label") ?? "").trim();
      if (!label || !ARIA_AD_RE.test(label)) continue;
      if (!topArea(element, node)) continue;
      signals.push("sponsored markup");
      break;
    }
  }

  const nodes = Array.from(element.querySelectorAll<HTMLElement>("span, a, div[role='button'], [role='link']"));
  for (const node of nodes) {
    if (signals.length >= 3) break;
    const text = (node.innerText || node.textContent || "").trim();
    if (!text || text.length > 24) continue;
    if (!LABEL.test(text)) continue;
    if (node.querySelector("span, a, div")) continue; // container, not the label itself
    if (!topArea(element, node)) continue;
    if (!signals.includes(text)) signals.push(text);
  }

  return signals;
}

/** Group and forum posts are discussion threads, not feed posts. */
export function deriveForum(platform: Platform, surface: Surface): boolean {
  return surface === "group" || surface === "forum" || platform === "reddit";
}
