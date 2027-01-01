import { getLocale, type Locale } from "./i18n-core";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Locales accepted by the archive's relative-time helpers. */
export type AgoLocale = Locale;

const DATE_LOCALE: Record<Locale, string | undefined> = {
  en: undefined,
  "zh-Hant": "zh-Hant",
  "zh-Hans": "zh-Hans",
  ja: "ja",
  ko: "ko",
  es: "es",
  fr: "fr",
  de: "de",
  "pt-BR": "pt-BR",
  it: "it",
  ru: "ru",
  ar: "ar",
  hi: "hi",
  bn: "bn",
  ur: "ur",
  id: "id",
  tr: "tr",
  vi: "vi",
};

export function timeAgo(timestamp: number, now = Date.now(), locale: AgoLocale = "en"): string {
  const diff = Math.max(0, now - timestamp);
  const zh = locale === "zh-Hant" ? "zh-Hant" : locale === "zh-Hans" ? "zh-Hans" : null;
  const minutes = Math.floor(diff / MINUTE);
  const hours = Math.floor(diff / HOUR);
  const days = Math.floor(diff / DAY);

  if (!zh && locale !== "en") {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
    if (diff < MINUTE) return relative.format(0, "second");
    if (diff < HOUR) return relative.format(-minutes, "minute");
    if (diff < DAY) return relative.format(-hours, "hour");
    if (diff < 2 * DAY) return relative.format(-1, "day");
    if (diff < 7 * DAY) return relative.format(-days, "day");
  }

  if (diff < MINUTE) return zh === "zh-Hant" ? "剛剛" : zh ? "刚刚" : "just now";
  if (diff < HOUR) return zh === "zh-Hant" ? `${minutes} 分鐘前` : zh ? `${minutes} 分钟前` : `${minutes} min ago`;
  if (diff < DAY) return zh === "zh-Hant" ? `${hours} 小時前` : zh ? `${hours} 小时前` : `${hours} h ago`;
  if (diff < 2 * DAY) return zh ? "昨天" : "yesterday";
  if (diff < 7 * DAY) return zh === "zh-Hant" ? `${days} 天前` : zh ? `${days} 天前` : `${days} days ago`;
  return new Date(timestamp).toLocaleDateString(DATE_LOCALE[locale], {
    day: "numeric",
    month: "short",
    year: new Date(timestamp).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
  });
}

/**
 * Coarse age for old posts: "6 weeks ago", "4 months ago", "2 years ago".
 * timeAgo() switches to a calendar date after a week, which is right for a
 * recent-items list but loses the "how long have I kept this" cue.
 */
export function longAgo(timestamp: number, now = Date.now(), locale: AgoLocale = "en"): string {
  const zh = locale === "zh-Hant" ? "zh-Hant" : locale === "zh-Hans" ? "zh-Hans" : null;
  const days = Math.max(0, Math.floor((now - timestamp) / DAY));
  const weeks = Math.max(1, Math.round(days / 7));
  if (!zh && locale !== "en") {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "always", style: "long" });
    if (days < 56) return relative.format(-weeks, "week");
    if (days < 365) return relative.format(-Math.max(1, Math.round(days / 30.44)), "month");
    return relative.format(-Math.max(1, Math.floor(days / 365.25)), "year");
  }
  if (days < 56) {
    if (zh === "zh-Hant") return `${weeks} 週前`;
    if (zh) return `${weeks} 周前`;
    return `${weeks} ${weeks === 1 ? "week" : "weeks"} ago`;
  }
  if (days < 365) {
    const months = Math.max(1, Math.round(days / 30.44));
    if (zh === "zh-Hant") return `${months} 個月前`;
    if (zh) return `${months} 个月前`;
    return `${months} ${months === 1 ? "month" : "months"} ago`;
  }
  const years = Math.max(1, Math.floor(days / 365.25));
  if (zh === "zh-Hant") return `${years} 年前`;
  if (zh) return `${years} 年前`;
  return `${years} ${years === 1 ? "year" : "years"} ago`;
}

export function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(getLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function dayLabel(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  const today = new Date(now);
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diffDays = Math.round((startOfDay(today) - startOfDay(date)) / DAY);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return date.toLocaleDateString(getLocale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
}

export function formatCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

/** Human reading/visit duration: 45s, 12m, 1h 5m. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${Math.max(1, seconds)}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`);
}
