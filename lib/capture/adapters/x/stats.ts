import {
  authorAvatar,
  buildDraft,
  excludeMedia,
  isVideoThumbnailUrl,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  safeHttpUrl,
  sourceContext,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { MAX_MEDIA_PER_POST } from "../../../validate";
import { extractMedia } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import { AD_CARD_MARKER_RE, PROMOTED_BY_RE } from "../../../ui-vocab";
import { xSnowflakeTime } from "../../id-time";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { inNestedArticle, ownStatus } from "./shared";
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
 * Whether a control belongs to this card rather than to the quoted card nested
 * inside it. Quote children have their own action bar and analytics anchor.
 */
function ownCardNode(element: HTMLElement, node: HTMLElement): boolean {
  if (inNestedArticle(element, node)) return false;
  const holder = node.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
  return !(holder && holder !== element && element.contains(holder));
}

/** The bare rendered count ("12", "1.2K", "3千") used by X's counters. */
function bareCount(raw: string | null | undefined): number | undefined {
  const text = normalizeWhitespace(raw ?? "");
  if (!/^\d[\d.,]*(?:\s*[KkMmBbWw千萬万億亿])?$/.test(text)) return undefined;
  return parseCompactCount(text.replace(/\s+/g, ""));
}

/**
 * The leading numeric token in an accessible name or analytics anchor. X
 * renders the count before localized wording ("3430 Replies. Reply",
 * "18.3M Views"), so only the number is read and the wording is irrelevant.
 */
function leadingCount(raw: string | null | undefined): number | undefined {
  const text = normalizeWhitespace(raw ?? "");
  // The unit suffix must touch the number: "1.2K Likes" and the live
  // "18.3MViews" are compact counts, while "100 blorp" is just the number 100
  // followed by an unknown word (not 100 billion because it starts with "b").
  const match = text.match(/^\d[\d.,]*(?:[KkMmBbWw千萬万億亿])?/);
  return match ? parseCompactCount(match[0].replace(/\s+/g, "")) : undefined;
}

/**
 * View counts are only rendered next to the structurally-identified analytics
 * link (`href*="/analytics"`). Its accessible name (when present) or visible
 * text is "<count> <localized wording>"; only the leading number is read, never
 * the wording. Current X markup has no aria-label on the link and splits the
 * text into count/label children, so the visible text is also read.
 */
function analyticsViews(element: HTMLElement): number | undefined {
  for (const analytics of Array.from(
    element.querySelectorAll<HTMLAnchorElement>('a[href*="/analytics"]'),
  )) {
    if (!ownCardNode(element, analytics)) continue;
    const fromLabel = leadingCount(analytics.getAttribute("aria-label"));
    if (fromLabel !== undefined) return fromLabel;
    const fromText = leadingCount(analytics.innerText || analytics.textContent);
    if (fromText !== undefined) return fromText;
  }
  return undefined;
}

/**
 * Action-bar buttons are scoped by structural attributes and their count is a
 * bare number inside the button, so these counts survive any UI language.
 * Current X markup wraps each button in `[data-engagement-action="reply" |
 * "retweet" | "like" | "bookmark"]`; older captures used data-testid="reply" |
 * "retweet" | "like" | "bookmark" on the button. Accept both. These structural
 * counters are the only source for replies/reposts/likes/bookmarks: the
 * counts-group aria-label is localized prose and is never parsed for a field
 * name.
 */
const X_ACTION_FIELDS: Array<[testid: string, field: "comments" | "reposts" | "reactions" | "collects"]> = [
  ["reply", "comments"],
  ["retweet", "reposts"],
  ["like", "reactions"],
  ["bookmark", "collects"],
];

function actionBarCounts(element: HTMLElement): PostStats {
  const stats: PostStats = {};
  for (const [action, field] of X_ACTION_FIELDS) {
    for (const candidate of Array.from(
      element.querySelectorAll<HTMLElement>(
        `[data-testid="${action}"], [data-engagement-action="${action}"]`,
      ),
    )) {
      if (!ownCardNode(element, candidate)) continue;
      const button = candidate.matches("button")
        ? candidate
        : candidate.querySelector<HTMLElement>("button");
      if (!button || !ownCardNode(element, button)) continue;
      // The visible bare count is authoritative. Only when it is absent may
      // the button's own accessible name supply its leading numeric token.
      const visibleText = button.innerText || button.textContent || "";
      const value =
        bareCount(visibleText) ??
        leadingCount(button.getAttribute("aria-label"));
      if (value === undefined) continue;
      stats[field] = value;
      break;
    }
  }
  return stats;
}

function statsOf(element: HTMLElement): PostStats | undefined {
  const stats: PostStats = { ...actionBarCounts(element) };
  const views = analyticsViews(element);
  if (views !== undefined) stats.views = views;
  return Object.keys(stats).length > 0 ? stats : undefined;
}

function isAdCard(element: HTMLElement): boolean {
  const text = element.innerText || "";
  return text
    .split(/\n+/)
    .map((line) => normalizeWhitespace(line))
    .some(
      (line) =>
        line.length > 0 &&
        line.length <= 100 &&
        (AD_CARD_MARKER_RE.test(line) || PROMOTED_BY_RE.test(line)),
    );
}

/**
 * The opened status id when the page is a single status view. Sub-pages such
 * as /quotes or /likes are lists, not the conversation, and stay out.
 */
function conversationStatusId(): string | null {
  const match = location.pathname.match(/\/status\/(\d+)(?:\/(?:photo|video)\/\d+)?\/?$/);
  return match ? match[1]! : null;
}

/** Handle of the opened post's author: from the URL when it names one, else the DOM. */
function conversationFocalHandle(id: string): string | undefined {
  const fromPath = location.pathname.match(/^\/([A-Za-z0-9_]{1,30})\/status\//)?.[1];
  if (fromPath && fromPath !== "i" && fromPath !== "web") return fromPath;
  for (const node of Array.from(document.querySelectorAll<HTMLElement>(ITEM_SELECTOR))) {
    const status = ownStatus(node);
    if (status?.externalId === id) return status.handle;
  }
  return undefined;
}


export { analyticsViews, X_ACTION_FIELDS, actionBarCounts, statsOf, isAdCard, conversationStatusId, conversationFocalHandle };
