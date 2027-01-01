import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import { inNestedQuote } from "./links";

const TIME_LABEL_HINT =
  /(?:刚刚|剛剛|今天|昨天|前天|(?:\d+\s*(?:秒|分钟|分鐘|小时|小時|天|周|週)\s*前?)|(?:\d{1,2}[-/月]\d{1,2}(?:日)?(?:\s+\d{1,2}:\d{2})?)|(?:\d{4}[-/年]\d{1,2}[-/月]\d{1,2}))/;

/**
 * The visible time anchor can append engagement copy after the date
 * ("<N>秒前 转赞人数超过90"), and the short relative form on s.weibo.com drops
 * the trailing "前" ("<N>秒 转赞人数超过600"). Keep only the leading date part;
 * an unrecognised label is returned untouched.
 */
const TIME_LABEL_PREFIX = new RegExp(
  "^(?:" +
    [
      "刚刚|剛剛",
      "\\d{4}\\s*[-/.年]\\s*\\d{1,2}\\s*[-/.月]\\s*\\d{1,2}\\s*日?(?:\\s*\\d{1,2}:\\d{2})?",
      "\\d{2}\\s*[-/.年]\\s*\\d{1,2}\\s*[-/.月]\\s*\\d{1,2}\\s*日?(?:\\s*\\d{1,2}:\\d{2})?",
      "\\d{1,2}\\s*[-/.月]\\s*\\d{1,2}\\s*日?(?:\\s*\\d{1,2}:\\d{2})?",
      "(?:今天|昨天|前天)(?:\\s*\\d{1,2}:\\d{2})?",
      "\\d+\\s*(?:秒|秒钟|分钟|分鐘|小时|小時|天|日|周|週)\\s*前?",
    ].join("|") +
    ")",
);

function trimTimeLabel(text: string): string {
  const match = text.match(TIME_LABEL_PREFIX);
  return match ? normalizeWhitespace(match[0]) || text : text;
}

function timeNodeOf(element: HTMLElement): HTMLElement | undefined {
  return Array.from(element.querySelectorAll<HTMLElement>('[class*="_time_"]')).find(
    (node) => !inNestedQuote(node, element) && node !== element,
  );
}

/**
 * The visible time link often prints only a relative label ("<N>小时前") while
 * its `title` carries the absolute stamp ("<ISO timestamp>"). Prefer that for
 * `postedAt`; the visible text stays the verbatim `postedLabel`.
 */
const ABSOLUTE_TIME_TITLE = /^\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}/;

function timeTitleOf(element: HTMLElement): string | null {
  const title = normalizeWhitespace(timeNodeOf(element)?.getAttribute("title") ?? "");
  return ABSOLUTE_TIME_TITLE.test(title) ? title : null;
}

/**
 * `<time datetime>` is machine-readable and language-neutral. Prefer it when
 * the visible label is translated (e.g. "<Mon D, YYYY>").
 */
function dateTimeStampOf(element: HTMLElement): number | null {
  const time = timeNodeOf(element);
  const raw =
    time?.querySelector<HTMLTimeElement>("time[datetime]")?.getAttribute("datetime") ??
    time?.getAttribute("datetime") ??
    element.querySelector<HTMLTimeElement>("time[datetime]")?.getAttribute("datetime") ??
    "";
  const stamp = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(stamp) ? stamp : null;
}

function labelOf(element: HTMLElement): string | null {
  const time = timeNodeOf(element);
  const explicit = normalizeWhitespace(time?.textContent ?? "");
  if (explicit) return trimTimeLabel(explicit);
  // Some layouts wrap the timestamp in a plain status anchor instead of a
  // hashed `_time_` class.
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (inNestedQuote(anchor, element)) continue;
    const text = normalizeWhitespace(anchor.textContent ?? "");
    if (text && text.length <= 32 && TIME_LABEL_HINT.test(text)) return trimTimeLabel(text);
  }
  return null;
}

function localDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): number | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return undefined;
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
  return date.getTime();
}

/** Weibo prints relative ("<N>分钟前"/"今天 <time>") and absolute ("<MM-DD HH:mm>") dates. */
function parseWeiboDate(raw: string | null, now = new Date()): number | null {
  if (!raw) return null;
  const text = normalizeWhitespace(raw);
  const nowMs = now.getTime();
  if (/刚刚|剛剛|just now|\bnow\b/i.test(text)) return nowMs;

  const dayWord = text.match(/(今天|昨天|前天)(?:\s*(\d{1,2}):(\d{2}))?/);
  if (dayWord) {
    const offset = dayWord[1] === "前天" ? 2 : dayWord[1] === "昨天" ? 1 : 0;
    const hour = dayWord[2] ? Number(dayWord[2]) : 0;
    const minute = dayWord[3] ? Number(dayWord[3]) : 0;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset, hour, minute, 0, 0).getTime();
  }

  const full = text.match(
    /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/,
  );
  if (full) {
    return (
      localDate(
        Number(full[1]),
        Number(full[2]),
        Number(full[3]),
        full[4] ? Number(full[4]) : 0,
        full[5] ? Number(full[5]) : 0,
      ) ?? null
    );
  }

  // The detail header prints a two-digit year: "<YY-MM-DD>". Without this
  // branch the short month-day regex below reads 26 as the month, localDate()
  // rejects it, and postedAt silently stays null. Fall through when the match
  // is not a valid full date (e.g. "<MM-DD HH:mm>" has no year at all).
  const shortYear = text.match(
    /(?:^|[^\d])(\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/,
  );
  if (shortYear) {
    const stamp = localDate(
      2000 + Number(shortYear[1]),
      Number(shortYear[2]),
      Number(shortYear[3]),
      shortYear[4] ? Number(shortYear[4]) : 0,
      shortYear[5] ? Number(shortYear[5]) : 0,
    );
    if (stamp !== undefined) return stamp;
  }

  const short = text.match(
    /(?:^|[^\d])(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/,
  );
  if (short) {
    const month = Number(short[1]);
    const day = Number(short[2]);
    const hour = short[3] ? Number(short[3]) : 0;
    const minute = short[4] ? Number(short[4]) : 0;
    let stamp = localDate(now.getFullYear(), month, day, hour, minute);
    // "<MM-DD>" on a January page belongs to the previous year.
    if (stamp !== undefined && stamp > nowMs + 86_400_000) {
      stamp = localDate(now.getFullYear() - 1, month, day, hour, minute);
    }
    return stamp ?? null;
  }

  // Relative labels come after the absolute branches: the short form on
  // s.weibo.com drops "前" ("<N>秒 转赞人数超过600"), but an optional "前" also
  // makes "<M月D日>" look like "19 days ago". Absolute dates win.
  const relative = text.match(
    /(?:^|[^\d月])(\d+)\s*(秒|秒钟|分鐘|分钟|分|小時|小时|天|日|周|週)\s*前?/,
  );
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2]!;
    let unitMs = 86_400_000;
    if (unit.startsWith("秒")) unitMs = 1000;
    else if (unit.startsWith("分")) unitMs = 60_000;
    else if (unit.startsWith("小") || unit === "時") unitMs = 3_600_000;
    else if (unit.startsWith("周") || unit.startsWith("週")) unitMs = 7 * 86_400_000;
    return nowMs - amount * unitMs;
  }

  return parseRelativeTime(text, now);
}

const PURE_COUNT = /^\d[\d,]*(?:\.\d+)?\s*[万萬千kKwW亿億]?\+?$/;


export { TIME_LABEL_HINT, timeNodeOf, ABSOLUTE_TIME_TITLE, timeTitleOf, dateTimeStampOf, labelOf, localDate, parseWeiboDate, PURE_COUNT };
