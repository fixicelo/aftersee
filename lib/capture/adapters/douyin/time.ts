import { normalizeWhitespace } from "../../../text";
import { innerTextLines, isDateLine, stripDateLabelPrefix } from "./shared";

function dateLabelOf(element: HTMLElement): string | null {
  const explicit = element.matches('[data-e2e="detail-video-publish-time"]')
    ? element
    : element.querySelector<HTMLElement>('[data-e2e="detail-video-publish-time"]');
  if (explicit) {
    const label = stripDateLabelPrefix(normalizeWhitespace(explicit.textContent ?? ""));
    if (label) return label;
  }
  for (const line of innerTextLines(element)) {
    const raw = line.replace(/^[·•]\s*/, "").trim();
    const candidate = stripDateLabelPrefix(raw);
    if (candidate && candidate.length <= 40 && isDateLine(candidate)) return candidate;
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

/** Douyin prints "<M月D日>", "<N>天前", "<N>小时前" and "发布时间：<ISO timestamp>". */
function parseDouyinDate(raw: string | null, now = new Date()): number | null {
  if (!raw) return null;
  const text = normalizeWhitespace(raw);
  const nowMs = now.getTime();
  if (/刚刚|剛剛|just now|\bnow\b/i.test(text)) return nowMs;

  const relative = text.match(/(\d+)\s*(秒|秒钟|分钟|分鐘|分|小时|小時|天|日|周|週)\s*前/);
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

  const dayWord = text.match(/(今天|昨天|前天)(?:\s*(\d{1,2}):(\d{2}))?/);
  if (dayWord) {
    const offset = dayWord[1] === "前天" ? 2 : dayWord[1] === "昨天" ? 1 : 0;
    const hour = dayWord[2] ? Number(dayWord[2]) : 0;
    const minute = dayWord[3] ? Number(dayWord[3]) : 0;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset, hour, minute, 0, 0).getTime();
  }

  // Date.parse understands "…T09:15:30Z" and numeric offsets; the generic
  // calendar matcher below would silently drop both the clock and the zone.
  const iso = text.match(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/,
  );
  if (iso) {
    const stamp = Date.parse(iso[0]);
    if (Number.isFinite(stamp)) return stamp;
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

  const short = text.match(
    /(?:^|[^\d])(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/,
  );
  if (short) {
    const month = Number(short[1]);
    const day = Number(short[2]);
    const hour = short[3] ? Number(short[3]) : 0;
    const minute = short[4] ? Number(short[4]) : 0;
    let stamp = localDate(now.getFullYear(), month, day, hour, minute);
    // A December date on a January page belongs to last year.
    if (stamp !== undefined && stamp > nowMs + 86_400_000) {
      stamp = localDate(now.getFullYear() - 1, month, day, hour, minute);
    }
    return stamp ?? null;
  }
  return null;
}

export { dateLabelOf, localDate, parseDouyinDate };
