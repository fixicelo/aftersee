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
import { LESS_LABEL_RE, MORE_LABEL_RE } from "../../../ui-vocab";
import { xSnowflakeTime } from "../../id-time";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import type { TextWithLang } from "./shared";
import { hrefPath, inNestedArticle, isHiddenNode, langWithin, ownStatus, stripPlayerChrome } from "./shared";
import { authorAnchor } from "./author";
import { inVideoChrome } from "./media";
import { xProfileHandle } from "./pages/path";
import { NOISE_LINE, SHOW_MORE_TEXT, TRANSLATION_MARKER, UNAVAILABLE_QUOTE, VERIFIED_BADGE_LABEL } from "./chrome";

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
 * Tweet text. New markup has no `[lang]` spans on most cards, so fall back to
 * the leaf text blocks of this card only (a quoted post is a nested <article>
 * and must not donate its words to the outer author).
 */
function leafText(leaf: HTMLElement): string {
  if (!leaf.querySelector('button, [role="button"]')) return leaf.innerText || leaf.textContent || "";
  // The "Show more" button is a child of the tweet's text div, so its label
  // would otherwise ride along at the end of the truncated text. Read a clone
  // without the button/role-button chrome; never remove anything in the live DOM.
  const clone = leaf.cloneNode(true) as HTMLElement;
  for (const button of Array.from(clone.querySelectorAll('button, [role="button"]'))) button.remove();
  return clone.innerText || clone.textContent || "";
}

/**
 * A video/music credit or a link card can render a foreign status link inside
 * a text leaf ("Example Page", "Example Artist"). The leaf's whole
 * text then belongs to that link, not to the tweet author. Only drop the leaf
 * when it is wholly that link's text, so a real sentence containing a link to
 * another post keeps its words.
 */
function isForeignStatusLeaf(
  leaf: HTMLElement,
  text: string,
  ownId: string | undefined,
  foreignTexts: Set<string>,
): boolean {
  for (const anchor of Array.from(leaf.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))) {
    // Match the path like ownStatus does: X profile/status links are often
    // relative, and parsePermalink rejects the test/base host.
    const match = hrefPath(anchor.href).match(STATUS_HREF);
    if (!match || match[2] === ownId) continue;
    const anchorText = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
    if (anchorText && text === anchorText) return true;
  }
  // A video/music credit can be rendered twice: once inside its status anchor
  // and once as a sibling text leaf. Drop the duplicate by exact text too.
  return foreignTexts.has(text);
}

/** Whole-leaf texts of status anchors that point at a different post (video
 * credits, quoted author names, link-card captions). */
function foreignStatusTexts(
  element: HTMLElement,
  ownId: string | undefined,
  quote?: HTMLElement | null,
): Set<string> {
  const texts = new Set<string>();
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))) {
    if (quote?.contains(anchor)) continue;
    if (inNestedArticle(element, anchor)) continue;
    const holder = anchor.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
    if (holder && holder !== element && element.contains(holder)) continue;
    const match = hrefPath(anchor.href).match(STATUS_HREF);
    if (!match || match[2] === ownId) continue;
    const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
    if (text.length >= 2) texts.add(text);
  }
  return texts;
}

function tweetText(element: HTMLElement, author: Author, quote?: HTMLElement | null): TextWithLang {
  const anchor = authorAnchor(element, null);
  const ownId = ownStatus(element)?.externalId;
  const foreignTexts = foreignStatusTexts(element, ownId, quote);
  const owned = (node: Element): boolean => {
    if (quote?.contains(node)) return false;
    return !inNestedArticle(element, node);
  };
  const skipText = (node: Element): boolean => !!node.closest('button, [role="button"]');
  const spanNodes = Array.from(element.querySelectorAll<HTMLElement>("[lang]")).filter(
    (span) =>
      !anchor?.contains(span) &&
      owned(span) &&
      !skipText(span) &&
      !isHiddenNode(span) &&
      // A name inside a link (video credit, link card) is never body copy.
      !span.closest("a") &&
      !inVideoChrome(span),
  );
  const spans: string[] = [];
  let spanLang: string | undefined;
  for (const span of spanNodes) {
    const value = normalizeWhitespace(span.innerText || span.textContent || "");
    if (
      value.length === 0 ||
      foreignTexts.has(value) ||
      TRANSLATION_MARKER.test(value) ||
      MORE_LABEL_RE.test(value) ||
      LESS_LABEL_RE.test(value) ||
      MEDIA_CHROME.test(value)
    ) {
      continue;
    }
    if (spans.length === 0) spanLang = langWithin(span, element);
    spans.push(value);
  }
  if (spans.length > 0) return { text: spans.join("\n"), lang: spanLang };

  const leaves = Array.from(element.querySelectorAll<HTMLElement>("div[dir]")).filter((node) => {
    if (node.querySelector("div[dir]")) return false;
    if (node.closest("a, button, [role='button']")) return false;
    if (inVideoChrome(node)) return false;
    return owned(node) && !isHiddenNode(node);
  });
  const lines: string[] = [];
  let leafLang: string | undefined;
  for (const leaf of leaves) {
    const text = normalizeWhitespace(leafText(leaf));
    // Short tweets are real tweets: "Agreed" (6 chars) used to be dropped by
    // the old 10-character floor. Keep any leaf with a letter or a digit and
    // let the noise filters below reject labels, counts and chrome.
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    if (MEDIA_CHROME.test(text)) continue;
    if (isForeignStatusLeaf(leaf, text, ownId, foreignTexts)) continue;
    if (MORE_LABEL_RE.test(text) || LESS_LABEL_RE.test(text)) continue;
    if (text === author.name) continue;
    if (NOISE_LINE.test(text)) continue;
    if (TRANSLATION_MARKER.test(text)) continue;
    if (/^\d+(\.\d+)?[KMB]?$/.test(text)) continue;
    if (!leafLang) leafLang = langWithin(leaf, element);
    if (!lines.includes(text)) lines.push(text);
  }
  return {
    text: lines.filter((line) => !MEDIA_CHROME.test(line)).join("\n"),
    lang: leafLang,
  };
}

/**
 * The visible post text, with the language THAT text declares. The hidden
 * original-language copy is not readable copy: it goes to `sourceText` only
 * and its `lang` is never borrowed for the stored (visible) text.
 */
function bodyText(element: HTMLElement, author: Author, quote?: HTMLElement | null): TextWithLang {
  const own = tweetText(element, author, quote);
  return { text: stripPlayerChrome(own.text), lang: own.lang };
}

/**
 * Article / card title + summary inside a quoted post. They live in anchor
 * blocks (not in the tweet's own text container), so tweetText cannot see
 * them. Profile and timestamp anchors are skipped; a status/article anchor
 * carrying block text leaves is a card.
 */
function quoteCardLines(node: HTMLElement): string[] {
  const lines: string[] = [];
  for (const anchor of Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const rawHref = anchor.getAttribute("href") ?? "";
    if (rawHref.startsWith("/") && PROFILE_PATH.test(hrefPath(rawHref).replace(/\/+$/, ""))) continue;
    const leaves = Array.from(anchor.querySelectorAll<HTMLElement>("div[dir]")).filter(
      (leaf) => !leaf.querySelector("div[dir]"),
    );
    for (const leaf of leaves) {
      if (leaf.closest("button, [role='button']")) continue;
      const text = normalizeWhitespace(leaf.innerText || leaf.textContent || "");
      if (text.length < 2) continue;
      if (NOISE_LINE.test(text) || /^article$/i.test(text)) continue;
      if (!lines.includes(text)) lines.push(text);
    }
  }
  return lines;
}

/**
 * Title + description for the post's own X Article preview card. The current-year
 * card is an anchor to the post's own status link whose visible block text is
 * "Article" + title + teaser summary (all anchor text, so tweetText skips it
 * as link copy). The title goes to `articleTitle`, the teaser to `description`.
 * A quoted Article card stays folded into the quote's text through
 * quoteCardLines.
 */
interface XArticlePreview {
  title: string;
  summary: string;
}

function articlePreview(element: HTMLElement, quote?: HTMLElement | null): XArticlePreview | undefined {
  const ownId = ownStatus(element)?.externalId;
  if (!ownId) return undefined;
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (quote?.contains(anchor) || inNestedArticle(element, anchor)) continue;
    const holder = anchor.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
    if (holder && holder !== element && element.contains(holder)) continue;
    if (isHiddenNode(anchor)) continue;
    const match = hrefPath(anchor.href).match(STATUS_HREF);
    if (!match || match[2] !== ownId) continue;
    const isArticleLabel = Array.from(anchor.querySelectorAll<HTMLElement>("span, div")).some((node) => {
      const text = normalizeWhitespace(node.innerText || node.textContent || "");
      return /^(?:article|文章)$/i.test(text);
    });
    if (!isArticleLabel) continue;
    const leaves = Array.from(anchor.querySelectorAll<HTMLElement>("div[dir]")).filter(
      (leaf) => !leaf.querySelector("div[dir]"),
    );
    const lines: string[] = [];
    for (const leaf of leaves) {
      if (leaf.closest("button, [role='button']")) continue;
      const text = normalizeWhitespace(leaf.innerText || leaf.textContent || "");
      if (text.length < 2) continue;
      if (/^(?:article|文章)$/i.test(text) || NOISE_LINE.test(text)) continue;
      if (!lines.includes(text)) lines.push(text);
    }
    // A bare title still names the Article; the teaser is optional.
    if (lines.length < 1) continue;
    const title = lines[0]!;
    const summary = lines.slice(1).join("\n").trim();
    return { title, summary: summary.slice(0, 8000) };
  }
  return undefined;
}

/**
 * Author follower count, only from where the DOM really shows it:
 *  - a followers link the card itself owns (some cards show one), or
 *  - the profile header, and only when the page is this author's profile.
 * Feed cards, quoted cards and follow-suggestion rows are never consulted.
 * `/verified_followers` is a fallback when `/followers` is absent.
 */
function followersFrom(
  element: HTMLElement,
  handle: string | undefined,
  surface: Surface,
): Pick<Author, "followers" | "followersLabel"> {
  const bare = (handle ?? "").replace(/^@/, "").trim().toLowerCase();
  if (!bare) return {};
  const plain = `/${bare}/followers`;
  const verified = `/${bare}/verified_followers`;
  const pathOf = (anchor: HTMLAnchorElement): string =>
    hrefPath(anchor.href).replace(/\/+$/, "").toLowerCase();
  const pick = (
    anchors: HTMLAnchorElement[],
    cardOnly: boolean,
  ): HTMLAnchorElement | null => {
    let plainHit: HTMLAnchorElement | null = null;
    let verifiedHit: HTMLAnchorElement | null = null;
    for (const anchor of anchors) {
      const path = pathOf(anchor);
      if (path !== plain && path !== verified) continue;
      if (isHiddenNode(anchor)) continue;
      if (cardOnly) {
        if (inNestedArticle(element, anchor)) continue;
        const holder = anchor.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
        if (holder && holder !== element && element.contains(holder)) continue;
      } else if (anchor.closest('article, [data-pressable-container="true"]')) {
        continue;
      }
      if (path === plain) plainHit ??= anchor;
      else verifiedHit ??= anchor;
    }
    return plainHit ?? verifiedHit;
  };
  let anchor = pick(
    Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="followers"]')),
    true,
  );
  if (!anchor && surface === "profile") {
    // The header count belongs to the profile owner's root, /with_replies,
    // /media and /reposts timelines alike; reserved product routes are not profiles.
    const profileHandle = xProfileHandle(new URL(location.href));
    if (profileHandle?.toLowerCase() === bare) {
      anchor = pick(
        Array.from(element.ownerDocument.querySelectorAll<HTMLAnchorElement>('a[href*="followers"]')),
        false,
      );
    }
  }
  if (!anchor) return {};
  const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
  const aria = normalizeWhitespace(anchor.getAttribute("aria-label") ?? "");
  const label = /\d/.test(text) ? text : /\d/.test(aria) ? aria : "";
  if (!label) return {};
  const followers = parseCompactCount(label);
  if (followers === undefined) return {};
  return { followers, followersLabel: label.slice(0, 80) };
}

function withCardLines(base: string, extra: string[]): string {
  if (extra.length === 0) return base;
  const seen = new Set(base.split("\n").map((line) => normalizeWhitespace(line)));
  const append = extra.filter((line) => !seen.has(line) && !base.includes(line));
  return [base, ...append].filter(Boolean).join("\n");
}


export { leafText, isForeignStatusLeaf, foreignStatusTexts, tweetText, bodyText, quoteCardLines, articlePreview, followersFrom, withCardLines };
export type { XArticlePreview };
