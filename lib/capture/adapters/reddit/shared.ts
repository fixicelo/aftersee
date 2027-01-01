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
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMedia } from "../../../media";
import { removeSearchParams } from "../../../url";
import { AD_LABEL_PREFIX_RE, AD_LABEL_RE } from "../../../ui-vocab";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";

// Reddit's /search results are not <shreddit-post> cards at all: they are
// plain `search-post-unit` rows with the author/subreddit/time/counts spread
// across telemetry JSON and faceplate elements (see the search helpers below).
const SEARCH_RESULT_SELECTOR = "[data-testid='search-post-unit']";
const ITEM_SELECTOR = `shreddit-post, shreddit-ad-post, [data-testid='post-container'], [data-testid='adpost'], ${SEARCH_RESULT_SELECTOR}`;
const AD_ITEM_SELECTOR =
  "shreddit-ad-post, [data-testid='adpost'], shreddit-post[data-shreddit-promoted='true']";
// Reddit's promoted markup is language-neutral (`shreddit-ad-post`,
// `[data-testid='adpost']`, `data-shreddit-promoted`), but a few plain-article
// wrappers only expose a localized accessible name / visible marker. The
// shared ad vocabulary covers those labels without a Reddit-only language list.
const AD_LABEL = AD_LABEL_PREFIX_RE;
const AD_MARKER_PREFIX = AD_LABEL_PREFIX_RE;
const AD_MARKER_LINE = new RegExp(`(?:${AD_LABEL_RE.source}|^[•·|]$)`, "iu");
const MEDIA_HOSTS = /^(?:i|preview|external-preview|v)\.redd\.it$|^i\.reddituploads\.com$|^preview\.redditmedia\.com$/;

function attr(element: HTMLElement, name: string): string {
  return (element.getAttribute(name) ?? "").trim();
}

function textLines(raw: string): string[] {
  return raw
    .split(/\n+|\s*\|\s*/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function countAttr(element: HTMLElement, ...names: string[]): number | undefined {
  for (const name of names) {
    const value = parseCompactCount(attr(element, name));
    if (value !== undefined) return value;
  }
  return undefined;
}

function labelText(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

export { SEARCH_RESULT_SELECTOR, ITEM_SELECTOR, AD_ITEM_SELECTOR, AD_LABEL, AD_MARKER_PREFIX, AD_MARKER_LINE, MEDIA_HOSTS, attr, textLines, countAttr, labelText, objectValue };
