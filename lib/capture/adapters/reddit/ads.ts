import {
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
  type StatRule,
} from "../../adapter";
import { AD_CTA_RE } from "../../../ui-vocab";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMedia } from "../../../media";
import { removeSearchParams } from "../../../url";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { outboundOf } from "./links";
import { AD_ITEM_SELECTOR, AD_LABEL, AD_MARKER_LINE, AD_MARKER_PREFIX, ITEM_SELECTOR, MEDIA_HOSTS, attr, labelText, textLines } from "./shared";
import { cardBody } from "./text";

/**
 * Promoted cards are usually `<shreddit-ad-post>`, but some surfaces wrap
 * them in a plain article whose only hint is an aria-label ("Ad",
 * "Promoted", "Advertisement: …"). Resolve that label back to the card root.
 */
function adRootFor(node: HTMLElement): HTMLElement {
  const explicit = node.closest<HTMLElement>(ITEM_SELECTOR);
  if (explicit) return explicit;
  return node.closest<HTMLElement>('article, [role="article"], .thing') ?? node;
}

function looksLikeAdCard(element: HTMLElement): boolean {
  if (element.matches(`${AD_ITEM_SELECTOR}, article, [role="article"], .thing`)) return true;
  return (element.innerText || element.textContent || "").trim().length >= 30;
}

function isAdElement(element: HTMLElement): boolean {
  if (element.matches(AD_ITEM_SELECTOR)) return true;
  if (attr(element, "data-shreddit-promoted") === "true") return true;
  if (AD_LABEL.test(attr(element, "aria-label"))) return true;
  return Array.from(element.querySelectorAll<HTMLElement>("[aria-label]")).some((node) => {
    if (!AD_LABEL.test(attr(node, "aria-label"))) return false;
    const owner = node.closest(ITEM_SELECTOR);
    return !owner || owner === element;
  });
}

/** Visible headline fallback for ads, which omit `post-title`/headings. */
function adTitle(element: HTMLElement): string {
  const raw = element.innerText || element.textContent || "";
  for (const line of textLines(raw)) {
    const cleaned = line.replace(AD_MARKER_PREFIX, "").trim();
    if (!cleaned) continue;
    if (/^(?:u|r)\/[A-Za-z0-9_-]+\/?$/i.test(cleaned)) continue;
    if (AD_MARKER_LINE.test(cleaned)) continue;
    return cleaned;
  }
  return "";
}

const AD_CTA = AD_CTA_RE;
const DOMAIN_LINE = /^(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i;

/**
 * A promoted card's call to action is a link/button, so its visible line can
 * be recognized structurally (same-card interactive text) without knowing the
 * language. The word list above still catches a CTA rendered as plain text.
 */
function adCtaTexts(element: HTMLElement): Set<string> {
  const texts = new Set<string>();
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(
      'a, button, [role="button"], [data-testid*="cta" i], [slot*="cta" i]',
    ),
  )) {
    const owner = node.closest(ITEM_SELECTOR);
    if (owner && owner !== element) continue;
    const text = labelText(node.textContent);
    if (text) texts.add(text);
  }
  return texts;
}

function adBody(element: HTMLElement): string {
  const slot = cardBody(element)
    .replace(AD_MARKER_PREFIX, "")
    .trim();
  if (slot) return slot;
  // Promoted cards rarely expose a `text-body` slot: their copy is just
  // visible lines after the "Advertisement: …" headline. Keep those lines,
  // dropping the metadata (u/…, •, Ad), the sponsor domain and the CTA.
  const title = adTitle(element);
  const ctas = adCtaTexts(element);
  const lines = textLines(element.innerText || element.textContent || "")
    .map((line) => line.replace(AD_MARKER_PREFIX, "").trim())
    .filter(Boolean)
    .filter((line) => !/^(?:u|r)\/[A-Za-z0-9_-]+\/?$/i.test(line))
    .filter((line) => !AD_MARKER_LINE.test(line))
    .filter((line) => !ctas.has(line) && !AD_CTA.test(line))
    .filter((line) => !DOMAIN_LINE.test(line))
    .filter((line) => line !== title && !line.startsWith(title));
  return Array.from(new Set(lines)).join("\n");
}

function adText(element: HTMLElement, title: string): string {
  const body = adBody(element);
  if (!body) return title;
  if (!title || title === "Sponsored post") return body;
  if (body.startsWith(title)) return body;
  return `${title}\n\n${body}`;
}

/** Ads link to a sponsor site; the visible domain is the most stable hint. */
function adOutbound(element: HTMLElement): string | undefined {
  const raw = element.innerText || element.textContent || "";
  for (const line of textLines(raw)) {
    if (!DOMAIN_LINE.test(line)) continue;
    const url = safeHttpUrl(/^https?:\/\//i.test(line) ? line : `https://${line}`);
    if (!url) continue;
    try {
      const host = new URL(url).hostname.replace(/^www\./, "");
      if (/(?:^|\.)reddit\.com$|(?:^|\.)redd\.it$/.test(host)) continue;
      if (MEDIA_HOSTS.test(host)) continue;
    } catch {
      continue;
    }
    return url;
  }
  const direct = outboundOf(element);
  if (direct) return direct;
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const owner = anchor.closest(ITEM_SELECTOR);
    if (owner && owner !== element) continue;
    const url = safeHttpUrl(anchor.href);
    if (!url) continue;
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/^www\./, "");
      if (/(?:^|\.)reddit\.com$|(?:^|\.)redd\.it$/.test(host)) continue;
      if (MEDIA_HOSTS.test(host)) continue;
      if (/\.(?:jpe?g|png|gif|webp|mp4)$/i.test(parsed.pathname)) continue;
    } catch {
      continue;
    }
    return url;
  }
  return undefined;
}

export { adRootFor, looksLikeAdCard, isAdElement, adTitle, AD_CTA, DOMAIN_LINE, adCtaTexts, adBody, adText, adOutbound };
