import {
  authorIdFromHref,
  buildDraft,
  parseCompactCount,
  postedLabelFrom,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { isAvatarMediaUrl } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { INBOX_MONTHS } from "./stats";


type JsonObject = Record<string, unknown>;

function foldDateWords(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let inboxMonthCache: { key: string; lookup: Array<[string, number]> } | null = null;

/**
 * Intl carries the month names of every locale the browser knows. Build the
 * lookup from the page's language instead of hard-coding one language's month
 * abbreviations, so "<D Mon>" and "<M月D日>" resolve just like "<D Mon>".
 */
function inboxMonthLookup(): Array<[string, number]> {
  const locales: string[] = [];
  if (typeof document !== "undefined" && document.documentElement.lang) {
    locales.push(document.documentElement.lang);
  }
  if (typeof navigator !== "undefined") {
    if (navigator.language) locales.push(navigator.language);
    for (const language of navigator.languages ?? []) locales.push(language);
  }
  const key = Array.from(new Set(locales)).join("|");
  if (inboxMonthCache?.key === key) return inboxMonthCache.lookup;
  const months = new Map<string, number>();
  for (const [name, month] of Object.entries(INBOX_MONTHS)) months.set(name, month);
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
            const name = foldDateWords(part.value);
            if (name.length >= 2) months.set(name, month);
          }
        } catch {
          // An unknown locale tag simply falls back to the built-in map.
        }
      }
    }
  }
  const lookup = Array.from(months.entries()).sort((a, b) => b[0].length - a[0].length);
  inboxMonthCache = { key, lookup };
  return lookup;
}

/**
 * The reader inbox timestamp is plain text: a clock time for today ("<time>")
 * or a short date ("<D Mon>"). Unlike post pages it has no <time> element and
 * no aria-label carrying the date.
 */
function inboxTimestampPosted(element: HTMLElement): { label: string; at: number | null } | null {
  const node = element.querySelector<HTMLElement>('[class*="inbox-item-timestamp"]');
  if (!node) return null;
  const label = normalizeWhitespace(node.textContent ?? "");
  if (!label) return null;
  const explicitDate = node.querySelector("time[datetime]")?.getAttribute("datetime");
  if (explicitDate) {
    const at = Date.parse(explicitDate);
    if (Number.isFinite(at)) return { label, at };
  }
  const now = new Date();
  const clock = label.match(/^(\d{1,2}):(\d{2})$/);
  if (clock) {
    const at = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      Number(clock[1]),
      Number(clock[2]),
      0,
      0,
    ).getTime();
    return { label, at: Number.isFinite(at) ? at : null };
  }
  const folded = foldDateWords(label);
  const monthHit = inboxMonthLookup().find(([name]) => folded.includes(name));
  if (monthHit) {
    const withoutMonth = `${folded.slice(0, folded.indexOf(monthHit[0]))} ${folded.slice(folded.indexOf(monthHit[0]) + monthHit[0].length)}`;
    const numbers = Array.from(withoutMonth.matchAll(/\d+/g), (match) => Number(match[0]));
    const explicitYear = numbers.find((value) => value >= 1000);
    const day = numbers.find((value) => value !== explicitYear && value >= 1 && value <= 31);
    if (day !== undefined) {
      const year = explicitYear ?? now.getFullYear();
      let at = new Date(year, monthHit[1], day, 0, 0, 0, 0).getTime();
      // A visible short date is never in the future; treat a later calendar
      // date this year as last year's.
      if (explicitYear === undefined && at > now.getTime()) {
        at = new Date(year - 1, monthHit[1], day, 0, 0, 0, 0).getTime();
      }
      if (Number.isFinite(at)) return { label, at };
    }
  }
  return { label, at: null };
}

const HEART_ICON = /(?:^|\s)lucide-heart(?:\s|$)/;
const REPEAT_ICON = /(?:^|\s)lucide-repeat(?:-?2)?(?:\s|$)/;

/**
 * Reader cards (search, home, note permalinks) show a short label ("3d",
 * "<D Mon>") in an anchor whose `title` attribute carries the full date:
 * `title="<D Mon YYYY>, <time>"`. That attribute is the only place the exact
 * time lives, so use it for postedAt while keeping the visible label.
 */
function titledDatePosted(element: HTMLElement): { label: string; at: number } | null {
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[title]"))) {
    const title = normalizeWhitespace(node.getAttribute("title") ?? "");
    if (!/\d{1,2}:\d{2}/.test(title)) continue;
    let at: number = Date.parse(title);
    if (!Number.isFinite(at)) {
      const folded = foldDateWords(title);
      const clock = folded.match(/(\d{1,2})\s*[:h]\s*(\d{2})/);
      const monthHit = inboxMonthLookup().find(([name]) => name.length >= 3 && folded.includes(name));
      if (!clock || !monthHit) continue;
      const rest = folded.replace(/\d{1,2}\s*[:h]\s*\d{2}/, " ");
      const numbers = Array.from(rest.matchAll(/\d+/g), (match) => Number(match[0]));
      const year = numbers.find((value) => value >= 1000);
      const day = numbers.find((value) => value !== year && value >= 1 && value <= 31);
      if (year === undefined || day === undefined) continue;
      at = new Date(year, monthHit[1], day, Number(clock[1]), Number(clock[2]), 0, 0).getTime();
      if (!Number.isFinite(at)) continue;
    }
    const label = normalizeWhitespace(node.textContent ?? "");
    if (!label) continue;
    return { label, at };
  }
  return null;
}


export {
  foldDateWords,
  inboxMonthLookup,
  inboxTimestampPosted,
  titledDatePosted,
  HEART_ICON,
  REPEAT_ICON,
};
