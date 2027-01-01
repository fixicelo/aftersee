import {
  authorIdFromHref,
  buildDraft,
  excludeMedia,
  genericText,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped, isAvatarMediaUrl } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, LinkPreview, MediaRef, PostDraft, QuotedRef, Surface } from "../../../types";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

const MONTHS: Record<string, number> = {
  january: 0,
  jan: 0,
  february: 1,
  feb: 1,
  march: 2,
  mar: 2,
  april: 3,
  apr: 3,
  may: 4,
  june: 5,
  jun: 5,
  july: 6,
  jul: 6,
  august: 7,
  aug: 7,
  september: 8,
  sep: 8,
  sept: 8,
  october: 9,
  oct: 9,
  november: 10,
  nov: 10,
  december: 11,
  dec: 11,
};

function zonedLocalTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number | null {
  if (![year, month, day, hour, minute].every(Number.isFinite)) return null;
  if (month < 0 || month > 11 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  const date = new Date(year, month, day, hour, minute, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return date.getTime();
}

function foldBlueskyDateWords(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let blueskyMonthCache: { key: string; lookup: Array<[string, number]> } | null = null;

/**
 * Month names are UI-language dependent. Read them from Intl for the page's
 * locale instead of keeping only English month abbreviations; English stays
 * in the lookup as a fallback for pages without a language tag.
 */
function blueskyMonthLookup(): Array<[string, number]> {
  const locales: string[] = [];
  if (typeof document !== "undefined" && document.documentElement.lang) {
    locales.push(document.documentElement.lang);
  }
  if (typeof navigator !== "undefined") {
    if (navigator.language) locales.push(navigator.language);
    for (const language of navigator.languages ?? []) locales.push(language);
  }
  const key = Array.from(new Set(locales)).join("|");
  if (blueskyMonthCache?.key === key) return blueskyMonthCache.lookup;
  const months = new Map<string, number>();
  for (const [name, month] of Object.entries(MONTHS)) months.set(foldBlueskyDateWords(name), month);
  for (const locale of locales) {
    for (let month = 0; month < 12; month += 1) {
      for (const width of ["short", "long"] as const) {
        try {
          const parts = new Intl.DateTimeFormat(locale, {
            day: "numeric",
            month: width,
            year: "numeric",
            calendar: "gregory",
          }).formatToParts(new Date(2021, month, 15));
          for (const part of parts) {
            if (part.type !== "month") continue;
            const name = foldBlueskyDateWords(part.value);
            if (name.length >= 2) months.set(name, month);
          }
        } catch {
          // An unknown locale tag simply falls back to the built-in map.
        }
      }
    }
  }
  const lookup = Array.from(months.entries()).sort((a, b) => b[0].length - a[0].length);
  blueskyMonthCache = { key, lookup };
  return lookup;
}

/**
 * Parse the timestamp tooltip Bluesky puts on a post's time link, e.g.
 * "<D Mon YYYY> at <time>" or "17 octobre prior-year à <time>". The tooltip has
 * no timezone and is rendered in the viewer's local time, so build a local
 * Date rather than using Date.parse (which rejects separators and guesses UTC).
 */
function parseBlueskyDate(raw: string | null | undefined): number | null {
  const text = normalizeWhitespace(raw ?? "");
  if (!text) return null;

  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? null : parsed;
  }

  const clock = text.match(/(?:^|\s)(\d{1,2}):(\d{2})(?:\s*([AaPp][Mm]))?/);
  const hour = clock ? Number(clock[1]) : 0;
  const minute = clock ? Number(clock[2]) : 0;
  const meridiem = clock?.[3]?.toLowerCase();
  const datePart = clock
    ? `${text.slice(0, clock.index)} ${text.slice((clock.index ?? 0) + clock[0].length)}`
    : text;
  const folded = foldBlueskyDateWords(datePart);
  const monthHit = blueskyMonthLookup().find(([name]) => folded.includes(name));
  if (monthHit) {
    const monthIndex = folded.indexOf(monthHit[0]);
    const withoutMonth = `${folded.slice(0, monthIndex)} ${folded.slice(monthIndex + monthHit[0].length)}`;
    const numbers = Array.from(withoutMonth.matchAll(/\d+/g), (match) => Number(match[0]));
    const year = numbers.find((value) => value >= 1000);
    const day = numbers.find((value) => value !== year && value >= 1 && value <= 31);
    if (year !== undefined && day !== undefined) {
      let parsedHour = hour;
      if (meridiem) {
        if (parsedHour < 1 || parsedHour > 12) return null;
        parsedHour = (parsedHour % 12) + (meridiem === "pm" ? 12 : 0);
      }
      return zonedLocalTime(year, monthHit[1], day, parsedHour, minute);
    }
  }

  const fallback = Date.parse(text);
  return Number.isNaN(fallback) ? null : fallback;
}

function timeAnchorLabel(anchor: Element): string | null {
  const text = normalizeWhitespace(anchor.textContent ?? "")
    .replace(/^[·•]\s*/, "")
    .replace(/\s*[·•]$/, "")
    .trim();
  return text || null;
}

/** Owner-scoped post links: quoted cards carry their own time link. */
function ownerPostAnchors(element: HTMLElement, scope: ParentNode = element): HTMLAnchorElement[] {
  return Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/post/"]')).filter(
    (anchor) => anchor.closest(ITEM_SELECTOR) === element,
  );
}

function postedOf(element: HTMLElement, scope: ParentNode = element): { label: string | null; at: number | null } {
  for (const anchor of ownerPostAnchors(element, scope)) {
    const label = timeAnchorLabel(anchor);
    const aria = normalizeWhitespace(anchor.getAttribute("aria-label") ?? "");
    const ariaAt = parseBlueskyDate(aria);
    const labelAt = label ? (parseBlueskyDate(label) ?? parseRelativeTime(label)) : null;
    const at = ariaAt ?? labelAt;
    if (at !== null) return { label, at };
  }

  for (const node of Array.from(scope.querySelectorAll<HTMLTimeElement>("time[datetime]"))) {
    if (node.closest(ITEM_SELECTOR) !== element) continue;
    const parsed = Date.parse(node.getAttribute("datetime") ?? "");
    if (!Number.isNaN(parsed)) return { label: timeAnchorLabel(node), at: parsed };
  }

  // Localized date anchors may not use /post/ hrefs; pick up any date tooltip.
  for (const node of Array.from(scope.querySelectorAll<HTMLElement>("[aria-label]"))) {
    if (node.closest(ITEM_SELECTOR) !== element) continue;
    const at = parseBlueskyDate(node.getAttribute("aria-label"));
    if (at !== null) return { label: timeAnchorLabel(node), at };
  }

  // The focused post of a thread has neither a time link nor a tooltip: it
  // renders the date as a plain leaf, e.g. "22:48 · <D Mon YYYY>". Accept only
  // a short date-looking leaf (year + localized month) that is not the post
  // prose, a link card or an embedded quote (both are role=link).
  for (const node of Array.from(scope.querySelectorAll<HTMLElement>('div[dir="auto"], span[dir="auto"]'))) {
    if (node.children.length > 0) continue;
    if (node.closest(ITEM_SELECTOR) !== element) continue;
    if (node.closest('a, [role="link"], [data-word-wrap], [data-testid="postText"]')) continue;
    const label = normalizeWhitespace(node.textContent ?? "");
    if (!label || label.length > 60 || !/\d{4}/.test(label)) continue;
    const folded = foldBlueskyDateWords(label);
    if (!blueskyMonthLookup().some(([name]) => folded.includes(name))) continue;
    const at = parseBlueskyDate(label);
    if (at === null) continue;
    return { label, at };
  }

  return { label: null, at: null };
}

export { MONTHS, zonedLocalTime, foldBlueskyDateWords, blueskyMonthLookup, parseBlueskyDate, timeAnchorLabel, ownerPostAnchors, postedOf };
