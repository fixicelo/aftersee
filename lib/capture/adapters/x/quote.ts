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
import { hasMonthName, isTimestampTimeLabel } from "../../../time-parse";
import { xSnowflakeTime } from "../../id-time";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { hasTranslationMarker, hiddenOriginalText, hrefPath, ownStatus, parseXTimeLabel, postedFrom, statusPermalink, stripPlayerChrome, translatedFromLabel } from "./shared";
import { authorFor } from "./author";
import { bodyText, quoteCardLines, withCardLines } from "./text";
import { statsOf } from "./stats";
import {
  NOISE_LINE,
  SHOW_MORE_TEXT,
  TRANSLATION_MARKER,
  UNAVAILABLE_QUOTE,
  VERIFIED_BADGE_LABEL,
  hasLoadedQuoteStructure,
  isUnavailableQuoteFrame,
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
function ownExternalId(element: HTMLElement): string | undefined {
  return ownStatus(element)?.externalId ?? pickPermalink(element, "x")?.info.externalId;
}

/**
 * The card of the referenced (quoted) post. Prefer a nested <article>; newer
 * markup renders the reference as a link block that owns a different status
 * link, and an unavailable reference has no status link at all.
 */
function quoteNode(element: HTMLElement): HTMLElement | null {
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("article"))) {
    if (node !== element && element.contains(node)) return node;
  }

  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(
      'div[role="link"], [data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]',
    ),
  )) {
    if (node === element || !element.contains(node)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (text.length === 0 || text.length > 80) continue;
    // The live unavailable placeholder is an embedded frame with no loaded
    // quote content; the loaded shape wins over placeholder-like words in a
    // real quoted post's body.
    if (isUnavailableQuoteFrame(node)) return node;
    if (hasLoadedQuoteStructure(node)) continue;
    if (UNAVAILABLE_QUOTE.test(text)) return node;
  }

  const own = ownExternalId(element);
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))) {
    // Match the path like ownStatus does: in some DOMs status
    // links are relative, and parsePermalink rejects a non-X host.
    const match = hrefPath(anchor.href).match(STATUS_HREF);
    if (!match || match[2] === own) continue;
    const owner = anchor.closest<HTMLElement>('[data-testid="quoteTweet"], div[role="link"], blockquote');
    if (owner && owner !== element && element.contains(owner)) return owner;
  }
  return null;
}

interface QuotedParts {
  node: HTMLElement;
  ref: QuotedRef;
  media: MediaRef[];
  text: string;
}

/** First visible lines of a quoted card's header (name / @handle / date). */
function quotedHeaderLines(node: HTMLElement): string[] {
  return (node.innerText || node.textContent || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 10);
}

/**
 * X's current quote card has no anchors at all (the handle is only the avatar's
 * alt text). When the anchor-based lookup finds nothing, read the header
 * lines: "Display Name" then "@example".
 */
function fallbackQuotedAuthor(node: HTMLElement, author: Author): Author {
  const lines = quotedHeaderLines(node);
  const handleIndex = lines.findIndex((line) => /^@[A-Za-z0-9_]{1,30}$/.test(line));
  if (handleIndex < 0) return author;
  const handle = lines[handleIndex]!.slice(1);
  // An anchorless translated quote has no /status/ link inside it, so the
  // anchor fallback grabs the first @mention in the translated body. The
  // visible header line ("@example") is authoritative: when it disagrees
  // with the anchor-derived handle, prefer the header.
  const agrees = (author.handle ?? "").replace(/^@/, "").toLowerCase() === handle.toLowerCase();
  if (agrees && author.name !== "Unknown") return author;
  const previous = handleIndex > 0 ? lines[handleIndex - 1] : undefined;
  const name =
    previous && previous.length <= 80 && !previous.startsWith("@") && !hasMonthName(previous)
      ? previous
      : handle;
  return {
    ...author,
    name,
    handle,
    url: `https://x.com/${handle}`,
  };
}

/** The anchor-less current quote card prints its date as a bare "<Mon D>" / "15h" line. */
function fallbackQuotedPosted(node: HTMLElement): { label: string | null; at: number | null } {
  for (const line of quotedHeaderLines(node)) {
    if (line.length > 32 || !isTimestampTimeLabel(line)) continue;
    const at = parseXTimeLabel(line);
    if (at !== null) return { label: line, at };
  }
  return { label: null, at: null };
}

function quotedFrom(element: HTMLElement, depth = 1): QuotedParts | null {
  const node = quoteNode(element);
  if (!node) return null;

  const visible = normalizeWhitespace(node.innerText || node.textContent || "");
  const unavailable =
    isUnavailableQuoteFrame(node) ||
    (!hasLoadedQuoteStructure(node) && UNAVAILABLE_QUOTE.test(visible));
  const status = ownStatus(node);
  const info = status ? statusPermalink(status) : null;

  if (unavailable) {
    return {
      node,
      ref: makeQuoted({
        platform: "x",
        externalId: info?.externalId ?? status?.externalId,
        url: info?.canonicalUrl,
        unavailable: true,
      }),
      media: [],
      text: "",
    };
  }

  const author = fallbackQuotedAuthor(node, authorFor(node, status));
  let posted = postedFrom(node, status);
  if (posted.at === null) {
    const fallback = fallbackQuotedPosted(node);
    if (fallback.at !== null) posted = fallback;
  }
  const quotedStats = statsOf(node);
  const quotedBody = bodyText(node, author);
  let text = stripPlayerChrome(withCardLines(quotedBody.text, quoteCardLines(node)));
  let media = extractMedia(node, 6);
  let innerDepth: number | undefined;
  const quotedTranslation = translatedFromLabel(node, null);
  const quotedSource = hasTranslationMarker(node, null)
    ? hiddenOriginalText(node, author, null)
    : null;
  if (depth < MAX_QUOTE_FOLD_DEPTH) {
    const nested = quotedFrom(node, depth + 1);
    if (nested) {
      // The schema keeps two quoted levels. Mirror validate's folding for
      // deeper chains: the inner words stay visible in the outer quote text,
      // and innerDepth > 1 tells the UI this quote itself contains a quote.
      const folded = [text, nested.text].filter(Boolean).join("\n\n");
      innerDepth = Math.min((nested.ref.innerDepth ?? 1) + 1, 2);
      media = media.length > 0 ? excludeMedia(media, nested.media) : nested.media;
      text = folded;
    }
  }
  return {
    node,
    ref: makeQuoted({
      platform: "x",
      externalId: info?.externalId ?? status?.externalId,
      url: info?.canonicalUrl,
      author,
      text,
      media,
      postedAt: posted.at,
      postedLabel: posted.label,
      lang: quotedBody.lang,
      translatedFrom: quotedTranslation,
      sourceText: quotedSource ? stripPlayerChrome(quotedSource.text) : undefined,
      stats: quotedStats,
      innerDepth,
    }),
    media,
    text,
  };
}

function quoteOwnerSelector(node: HTMLElement): string | undefined {
  if (node.getAttribute("data-testid") === "quoteTweet") return '[data-testid="quoteTweet"]';
  if (node.tagName === "ARTICLE") return "article";
  if (node.tagName === "BLOCKQUOTE") return "blockquote";
  // A link-block quote has no selector that would not also match link previews,
  // so its media is removed by URL below instead.
  return undefined;
}


export { ownExternalId, quoteNode, quotedHeaderLines, fallbackQuotedAuthor, fallbackQuotedPosted, quotedFrom, quoteOwnerSelector };
export type { QuotedParts };
