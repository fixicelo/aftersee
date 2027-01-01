import {
  authorAvatar,
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  isVideoThumbnailUrl,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { MAX_MEDIA_PER_POST } from "../../../validate";
import { extractMedia } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import { isTimestampTimeLabel, parseLocalizedDate } from "../../../time-parse";
import {
  AD_LABEL_RE,
  EDITED_ANY_RE,
  EDITED_LABEL_ONLY_RE,
  EDITED_LEADING_RE,
  EDITED_TRAILING_RE,
  LEARN_MORE_RE,
  PROMOTED_BY_RE,
  TRANSLATED_FROM_RE,
  TRANSLATION_ARIA_RE,
  TRANSLATION_CONTROL_SUFFIX_RE,
  TRANSLATION_TARGET_RE,
} from "../../../ui-vocab";
import { xSnowflakeTime } from "../../id-time";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { authorAnchor } from "./author";
import { inVideoChrome } from "./media";
import { foreignStatusTexts } from "./text";
import {
  NOISE_LINE,
  SHOW_MORE_TEXT,
  TRANSLATION_MARKER,
  UNAVAILABLE_QUOTE,
  VERIFIED_BADGE_LABEL,
  isTranslationGlyph,
} from "./chrome";

/**
 * X renders post cards either as `article[data-testid="tweet"]` /
 * `[role="article"]` with an inner `time[datetime]`, or as presentational
 * `article` elements with plain `div[dir="auto"]` text and no stable test
 * ids. Any article that owns a /<handle>/status/<id> link is a post card.
 */
const ITEM_SELECTOR = 'article[data-testid="tweet"], article[role="article"], article';
const STATUS_HREF = /^\/([A-Za-z0-9_]+)\/status\/(\d+)/;
const PROFILE_PATH = /^\/[A-Za-z0-9_]+$/;

const QUOTE_HOLDER_SELECTOR =
  '[data-testid="quoteTweet"], blockquote, [data-slot="embedded-tweet-frame"], div[role="link"], div[role="button"]';
/** The video player wrapper and the overlays it owns (credit, clock, controls).
 * They are chrome, never tweet text. */
const VIDEO_CHROME_SELECTOR =
  'video, [aria-label="Video"], [data-testid="videoPlayer"], [data-testid="videoComponent"]';
const MAX_QUOTE_FOLD_DEPTH = 3;
/** Video-player chrome ("00:00 / 00:37", "00:37") is not tweet copy. */
const MEDIA_CHROME = /^(?:\d{1,2}:\d{2}\s*(?:\/\s*\d{1,2}:\d{2})?\s*)+$/;
/**
 * The player's clock can sit on the same text node as the tweet and repeat,
 * e.g. "…next project\n00:00 / 00:3700:37". Only a line made entirely of time
 * tokens is chrome — a sentence that mentions a timestamp keeps its words.
 */
function isPlayerChromeLine(line: string): boolean {
  return MEDIA_CHROME.test(line.replace(/\s+/g, " ").trim());
}

function stripPlayerChrome(text: string): string {
  return text
    .split("\n")
    .filter((line) => !isPlayerChromeLine(line))
    .join("\n");
}
/** Promoted "Learn more" overlay CTA (never a whole sentence). */
const CTA_LABEL = LEARN_MORE_RE;

/**
 * "Show more" is a React button, so clicking it in our own test DOM works but
 * in the live page it mutates the card after render. Remember every button we
 * clicked; capture() runs on dwell/exit (and may retry), and without this a
 * second capture would keep clicking the same node while React catches up.
 */
const showMoreClicked = new WeakSet<HTMLElement>();

interface OwnStatus {
  anchor: HTMLAnchorElement;
  handle: string;
  externalId: string;
  /** The card's visible timestamp label when the anchor is the timestamp link. */
  timestamp: string | null;
}

function hrefPath(href: string): string {
  try {
    return new URL(href, "https://x.com").pathname;
  } catch {
    return "";
  }
}

/** Inline styles and hidden/aria-hidden ancestors: the original-language text
 * of a translated post is only in the DOM when its toggle content is mounted. */
function isHiddenNode(node: Element): boolean {
  if (node.closest("[hidden], .hidden")) return true;
  if (node.closest('[aria-hidden="true"]')) return true;
  for (let current: Element | null = node; current; current = current.parentElement) {
    const style = (current as HTMLElement).style;
    if (style && (style.display === "none" || style.visibility === "hidden")) return true;
  }
  return false;
}

/**
 * X translation rows put the Grok sprite outside any button in a short row
 * that also owns a "Show original" button. The same sprite is inside every
 * "Explain this post" button, so require the non-interactive glyph and the
 * row structure.
 */
function hasTranslationRowGlyph(element: HTMLElement, quote?: HTMLElement | null): boolean {
  for (const icon of Array.from(element.querySelectorAll<SVGElement>('svg[data-icon="icon-logo-grok"]'))) {
    if (quote?.contains(icon) || inNestedArticle(element, icon)) continue;
    // The icon itself carries aria-hidden="true" (decorative), so only an
    // aria-hidden ancestor tells us the row is actually out of the tree.
    if (isHiddenNode(icon.parentElement ?? icon)) continue;
    if (icon.closest('button, a, [role="button"], [role="link"]')) continue;
    const row = icon.closest("div");
    if (!row || !element.contains(row) || !row.querySelector("button")) continue;
    const text = normalizeWhitespace(row.textContent ?? "");
    if (text.length === 0 || text.length > 80) continue;
    if (!isTranslationGlyph(icon)) continue;
    return true;
  }
  return false;
}

function hasTranslationMarker(element: HTMLElement, quote?: HTMLElement | null): boolean {
  if (hasTranslationRowGlyph(element, quote)) return true;
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("span, div, button, [aria-label]"))) {
    if (quote?.contains(node)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (text.length > 0 && text.length <= 80 && TRANSLATION_MARKER.test(text)) return true;
    const aria = normalizeWhitespace(node.getAttribute("aria-label") ?? "");
    if (aria && TRANSLATION_ARIA_RE.test(aria) && TRANSLATION_TARGET_RE.test(aria)) return true;
  }
  return false;
}

/**
 * Source-language label X prints in the translation row:
 * "Translated from Chinese" -> "Chinese", "翻譯自中文" -> "中文". The row may
 * also join the toggle text onto the label ("Translated from ChineseShow
 * original") or wrap the label in a larger marker container, so strip the
 * control suffix and prefer the innermost (shortest) label. This is a human
 * label, never a BCP-47 `lang` value: it must not be copied into `lang`.
 */
const TRANSLATED_FROM_LABEL = TRANSLATED_FROM_RE;
const TRANSLATION_CONTROL_SUFFIX = TRANSLATION_CONTROL_SUFFIX_RE;
const TRANSLATED_FROM_MAX = 40;

function translatedFromLabel(element: HTMLElement, quote?: HTMLElement | null): string | undefined {
  let best: string | undefined;
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("span, div, button, [aria-label]"))) {
    if (quote?.contains(node) || isHiddenNode(node) || inNestedArticle(element, node)) continue;
    const raw = normalizeWhitespace(node.textContent ?? "");
    if (raw.length === 0 || raw.length > 80) continue;
    const match = raw.match(TRANSLATED_FROM_LABEL);
    if (!match) continue;
    const label = normalizeWhitespace(match[1]!.replace(TRANSLATION_CONTROL_SUFFIX, ""))
      .replace(/[\s:：·•\-–—.,]+$/, "");
    if (!label || label.length > TRANSLATED_FROM_MAX) continue;
    // Language names only: a wrapper's text may glue the first words of the
    // tweet onto the marker ("Translated from Chinese<...>"). Reject that.
    if (!/^[\p{L}\p{M}][\p{L}\p{M} .()'’,-]*$/u.test(label)) continue;
    if (!best || label.length < best.length) best = label;
  }
  return best;
}

/**
 * `text` is always the VISIBLE post copy the reader saw. When X translated
 * the post that is the translation; `translatedFrom` names the source
 * language and `sourceText` carries the hidden original when X mounted it
 * (v7.1). We never click "Show original": that changes what the reader sees.
 */
interface TextWithLang {
  text: string;
  lang?: string;
}

function hiddenOriginalText(
  element: HTMLElement,
  author: Author,
  quote?: HTMLElement | null,
): TextWithLang | null {
  const anchor = authorAnchor(element, null);
  const ownId = ownStatus(element)?.externalId;
  // A hidden copy of a video/music credit ("Example Artist") passes the author
  // and noise filters and, at 11 characters, used to outrank the real hidden
  // original text — replacing the whole translation with a credited name.
  const foreignTexts = foreignStatusTexts(element, ownId, quote);
  const candidates = Array.from(element.querySelectorAll<HTMLElement>('div[dir], [lang]')).filter((node) => {
    if (quote?.contains(node)) return false;
    if (anchor?.contains(node)) return false;
    if (node.closest("a, button, [role='button']")) return false;
    if (inVideoChrome(node)) return false;
    if (node.querySelector("div[dir], [lang]")) return false;
    return isHiddenNode(node);
  });
  let best: TextWithLang | null = null;
  for (const node of candidates) {
    const text = normalizeWhitespace(node.innerText || node.textContent || "");
    if (text.length < 10) continue;
    if (TRANSLATION_MARKER.test(text) || NOISE_LINE.test(text)) continue;
    if (MEDIA_CHROME.test(text)) continue;
    if (foreignTexts.has(text)) continue;
    if (text === author.name) continue;
    if (/^\d+(\.\d+)?[KMB]?$/.test(text)) continue;
    if (!best || text.length > best.text.length) {
      best = { text, lang: langWithin(node, element) };
    }
  }
  return best;
}

function cleanTimeLabel(raw: string | null | undefined): string {
  return normalizeWhitespace(raw ?? "")
    .replace(/^[·•\s]+/, "")
    .replace(/[·•\s]+$/, "")
    .trim();
}

/** BCP-47-ish tag from a DOM `lang` attribute, mirroring validate's normalizer. */
function cleanLangTag(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const tag = raw.trim().replace(/_/g, "-");
  return tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
}

/** The nearest declared language at or above `node`, staying inside the card. */
function langWithin(node: Element | null, root: HTMLElement): string | undefined {
  for (let current: Element | null = node; current && root.contains(current); current = current.parentElement) {
    const tag = cleanLangTag(current.getAttribute("lang"));
    if (tag) return tag;
  }
  return undefined;
}

/**
 * X labels an edited post "Last edited <time>" (current DOM: a separate line in
 * the author/timestamp row, e.g. "Last edited <time> · <Mon D, YYYY>"). The
 * marker set also covers X's localised strings; the time label itself has to
 * be present (or right next to it) so a tweet that merely contains the word
 * "edited" never flags itself.
 */
const EDITED_MARKER = EDITED_ANY_RE;
const EDITED_TIME_HINT = /\d|[·•:：]/;
const EDITED_LEADING = EDITED_LEADING_RE;
const EDITED_TRAILING = EDITED_TRAILING_RE;

/** Drop an "Edited"/"Last edited" marker so the stored label is just the time. */
function stripEditedTimeLabel(label: string): string {
  return label.replace(EDITED_LEADING, "").replace(EDITED_TRAILING, "").trim();
}

function isEditedLabel(raw: string): boolean {
  const text = normalizeWhitespace(raw);
  if (!text || text.length > 120) return false;
  if (!EDITED_MARKER.test(text)) return false;
  if (EDITED_LABEL_ONLY_RE.test(text)) return true;
  const withoutMarker = text.replace(EDITED_MARKER, "").replace(/[\s:：·•\-–—()[\]|/]/g, " ");
  if (isTimestampTimeLabel(withoutMarker) || EDITED_TIME_HINT.test(withoutMarker)) return true;
  // A standalone "Edited" / "已編輯" chip sitting next to the timestamp.
  const rest = text.replace(EDITED_MARKER, "").replace(/[\s:：·•\-–—()[\]|/]/g, "");
  return rest.length === 0;
}

/**
 * True when `node` lives inside a quoted <article> nested in `element`.
 * A quote rendered as a link block (`div[role="link"]`, `[data-testid="quoteTweet"]`)
 * still sits inside the outer <article>, so `closest("article") === element`
 * is too strict when `element` is that wrapper rather than the card itself.
 */
function inNestedArticle(element: HTMLElement, node: Element): boolean {
  const owner = node.closest("article");
  return !!owner && owner !== element && element.contains(owner);
}

/**
 * The timestamp shown by a status anchor. The current DOM dropped `<time>`; the
 * link text is now "1h" or "<time> · <Mon D, YYYY>" (sometimes only in
 * aria-label). Only a short label made of time pieces qualifies, so a video
 * credit or quote anchor whose text is a name is never mistaken for it.
 */
function timestampLabelOf(anchor: HTMLAnchorElement): string | null {
  const time = anchor.querySelector("time");
  if (time) return cleanTimeLabel(time.getAttribute("datetime") || time.textContent) || "time";
  for (const raw of [anchor.getAttribute("aria-label"), anchor.textContent]) {
    const label = stripEditedTimeLabel(cleanTimeLabel(raw));
    if (!label || label.length > 80) continue;
    if (isTimestampTimeLabel(label)) return label;
  }
  return null;
}

/** The author's profile handle: the "@handle" chip when present, else the first
 * non-empty profile link that is not inside a quoted card or a repost header. */
function primaryHandle(element: HTMLElement): string | null {
  const anchors = Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')).filter((anchor) => {
    if (isHiddenNode(anchor)) return false;
    if (inNestedArticle(element, anchor)) return false;
    const holder = anchor.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
    if (holder && holder !== element && element.contains(holder)) return false;
    const path = hrefPath(anchor.href).replace(/\/+$/, "");
    if (!PROFILE_PATH.test(path)) return false;
    return !/^\/(?:home|explore|search|notifications|messages|settings|i|compose|login|signup|tos|privacy)$/i.test(path);
  });
  const chip = anchors.find((anchor) => /^@[A-Za-z0-9_]{1,30}$/.test(cleanTimeLabel(anchor.textContent)));
  if (chip) return hrefPath(chip.href).replace(/^\/+|\/+$/g, "");
  const named = anchors.find((anchor) => cleanTimeLabel(anchor.textContent).length > 0);
  return named ? hrefPath(named.href).replace(/^\/+|\/+$/g, "") : null;
}

/**
 * The card's own status link. Quote wrappers (nested article, link block,
 * embedded frame), hidden duplicates and `/i/` links are skipped. Among the
 * remaining status anchors the card author's own handle wins over a video
 * credit / quoted author, and within that handle the timestamp anchor wins
 * over `/analytics`, `/photo/1` or other same-post sub-links. `/analytics` may
 * still identify a promoted card's post id, but is never used as the permalink
 * itself (see `statusPermalink`).
 */
function ownStatus(element: HTMLElement): OwnStatus | null {
  const primary = primaryHandle(element);
  let best: (OwnStatus & { score: number }) | null = null;
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))) {
    if (inNestedArticle(element, anchor)) continue; // a quoted tweet's nested article
    const quoteHolder = anchor.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
    if (quoteHolder && quoteHolder !== element && element.contains(quoteHolder)) continue;
    if (isHiddenNode(anchor)) continue;
    const path = hrefPath(anchor.href);
    if (/^\/i\//i.test(path)) continue;
    const match = path.match(STATUS_HREF);
    if (!match) continue;
    const handle = match[1]!;
    const externalId = match[2]!;
    const rest = path.slice(match[0].length).replace(/\/+$/, "");
    const timestamp = timestampLabelOf(anchor);
    let score = 0;
    if (primary) score += handle.toLowerCase() === primary.toLowerCase() ? 1000 : -40;
    if (timestamp) score += 100;
    if (rest === "") score += 10;
    else if (/^\/(?:analytics|photo|video|quotes|media_tags|article)(?:\/|$)/i.test(rest)) score += 4;
    else score -= 20;
    if (!best || score > best.score) best = { anchor, handle, externalId, timestamp, score };
  }
  if (!best) return null;
  const { anchor, handle, externalId, timestamp } = best;
  return { anchor, handle, externalId, timestamp };
}

/**
 * True when the card's own timestamp row carries X's "Edited" marker. The
 * current DOM puts "Last edited <time> · <Mon D, YYYY>" in a separate inline
 * element in the author/timestamp row (the same row that holds the author
 * name and the time anchor — two levels above the anchor). Stop there: the
 * next row up starts including the tweet's own words, and a tweet that says
 * "edited" is not an edited tweet. A quote has its own timestamp row and must
 * never flag the outer post.
 */
function editedFrom(
  element: HTMLElement,
  status: OwnStatus | null,
  quote?: HTMLElement | null,
): boolean {
  const anchor = status?.anchor ?? null;
  if (!status || !anchor || !element.contains(anchor)) return false;
  if (quote?.contains(anchor)) return false;
  // Current X exposes the edit history as a same-post /history link. Its
  // label is localized; the link path is the evidence. Reject quoted posts'
  // and other statuses' history links.
  const historyPath = `/${status.handle}/status/${status.externalId}/history`;
  for (const history of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))) {
    if (quote?.contains(history) || inNestedArticle(element, history)) continue;
    if (isHiddenNode(history)) continue;
    const holder = history.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
    if (holder && holder !== element && element.contains(holder)) continue;
    if (hrefPath(history.href).replace(/\/+$/, "") === historyPath) return true;
  }
  let node: Element | null = anchor;
  for (let depth = 0; node && depth <= 2; depth += 1) {
    if (node === element) break;
    const aria = node.getAttribute("aria-label");
    if (aria && isEditedLabel(aria)) return true;
    if (isEditedLabel(node.textContent ?? "")) return true;
    node = node.parentElement;
  }
  return false;
}

/** Canonical X status permalink: https://x.com/<handle>/status/<id>. The
 * observedURL is canonicalized too: analytics/photo/quotes suffixes and
 * tracking queries never become the stored permalink. */
function statusPermalink(status: OwnStatus): Permalink {
  const canonicalUrl = `https://x.com/${status.handle}/status/${status.externalId}`;
  return {
    externalId: status.externalId,
    canonicalUrl,
    observedUrl: canonicalUrl,
    kind: "post",
  };
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/**
 * Parse an absolute X timestamp label: "<time> · <Mon D, YYYY>", "<time> ·
 * <Mon D, YYYY>", "<Mon D>", "<Mon D, YYYY>". X's current DOM has no `<time>`
 * element; the label is the anchor text. Returns epoch ms in local time (the
 * same convention as Date.parse of an unqualified date), or null.
 */
function absoluteTimeFromLabel(label: string, now = Date.now()): number | null {
  return parseLocalizedDate(label, new Date(now));
}

function parseXTimeLabel(label: string | null | undefined, now = Date.now()): number | null {
  const cleaned = stripEditedTimeLabel(cleanTimeLabel(label));
  if (!cleaned) return null;
  return parseLocalizedDate(cleaned, new Date(now));
}

/**
 * postedAt for X: the old path (`<time datetime>` / full-month aria-label /
 * relative `<a><span>`) first, then the current timestamp anchor (relative "1h",
 * "<time> · <Mon D, YYYY>", "<Mon D>"). Never substitutes the capture time; when
 * a card is an untimestamped promoted card there is simply no postedAt.
 */
function postedFrom(
  element: HTMLElement,
  status: OwnStatus | null,
): { label: string | null; at: number | null } {
  const base = postedLabelFrom(element);
  if (base.at !== null) return base;
  const raw = status?.timestamp ?? null;
  const parsed = raw ? parseXTimeLabel(raw) : null;
  if (parsed !== null) {
    const label = raw && /^\d{4}-\d{2}-\d{2}T/.test(raw) ? base.label ?? raw : raw;
    return { label: label ?? base.label, at: parsed };
  }
  // Language-independent fallback: a status id is a snowflake whose high bits
  // are its creation time, so every UI language still yields a postedAt.
  const fromId = status?.externalId ? xSnowflakeTime(status.externalId) : null;
  if (fromId !== null) return { label: base.label, at: fromId };
  return base;
}

/**
 * Conservative X ad signals that the generic detector cannot see.
 * 1. Explicit "Ad from <domain>" / "Promoted by <name>" header labels (the
 *    current promoted shape) are trusted as-is.
 * 2. A "Learn more" CTA only marks an ad when the card has no timestamp at
 *    all. Organic posts that merely contain a "Learn more" link still carry
 *    their own timestamp anchor, so they are not flagged.
 */
function xAdSignals(
  element: HTMLElement,
  status: OwnStatus | null,
  posted: { label: string | null; at: number | null },
): string[] {
  const signals: string[] = [];
  const visible = (element.innerText || element.textContent || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of visible) {
    if (line.length > 60) continue;
    if (PROMOTED_BY_RE.test(line) || AD_LABEL_RE.test(line)) signals.push(line);
  }
  if (signals.length > 0) return Array.from(new Set(signals));
  // A real timestamp anchor disqualifies the CTA heuristic. A postedAt decoded
  // from the status id (snowflake) is not an anchor, so it does not.
  if (status?.timestamp || postedLabelFrom(element).at !== null) return [];

  const cta = Array.from(element.querySelectorAll<HTMLElement>('a, button, [role="button"], [role="link"], span')).some(
    (node) => {
      if (inNestedArticle(element, node)) return false;
      const holder = node.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
      if (holder && holder !== element && element.contains(holder)) return false;
      const text = normalizeWhitespace(node.innerText || node.textContent || "");
      return CTA_LABEL.test(text);
    },
  );
  return cta ? ["Learn more"] : [];
}

function hasOwnStatus(element: HTMLElement): boolean {
  return ownStatus(element) !== null;
}


export { isPlayerChromeLine, stripPlayerChrome, CTA_LABEL, showMoreClicked, hrefPath, isHiddenNode, hasTranslationMarker, TRANSLATED_FROM_LABEL, TRANSLATION_CONTROL_SUFFIX, TRANSLATED_FROM_MAX, translatedFromLabel, hiddenOriginalText, cleanTimeLabel, cleanLangTag, langWithin, EDITED_MARKER, EDITED_TIME_HINT, EDITED_LEADING, EDITED_TRAILING, stripEditedTimeLabel, isEditedLabel, inNestedArticle, timestampLabelOf, primaryHandle, ownStatus, editedFrom, statusPermalink, MONTH_INDEX, absoluteTimeFromLabel, parseXTimeLabel, postedFrom, xAdSignals, hasOwnStatus };
export type { OwnStatus, TextWithLang };
