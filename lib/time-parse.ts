/**
 * Locale-neutral capture date parsing.
 *
 * Capture adapters receive timestamps rendered in whatever UI language the
 * visitor selected. This module keeps the language knowledge in data tables
 * (unit aliases, relative-day words, month names from Intl) and exposes one
 * parser for the platform adapters instead of letting each adapter maintain
 * its own Chinese/English regexes.
 */
import { DATE_METADATA_PREFIX_RE, MONTH_NAMES } from "./ui-vocab";

const DAY_MS = 86_400_000;

/**
 * Relative-duration vocabulary for the interface languages of the supported
 * sites. The table is additive: the English regex still runs first, and these
 * aliases only recognise localised unit words / abbreviations after the same
 * "number + unit" shape. One alias table per unit class keeps this a single
 * linear pass instead of a per-locale parser.
 */
const RELATIVE_UNIT_MS: ReadonlyArray<[number, string]> = [
  [
    1_000,
    "s|sec|secs|second|seconds|seg|segs|segundo|segundos|seconde|secondes|sekunde|sekunden|secondo|secondi|sekunder|sekund|sekundy|sekundit|秒|秒鐘|秒钟|초|ثانية|ثواني|วินาที|שניות|שנייה|saniye|giây|detik|सेकंड|секунда|секунды|секунд|секунду|секунди",
  ],
  [
    60_000,
    "m|min|mins|minute|minutes|minuto|minutos|minuten|minuti|minutt|minutter|minut|minuty|minuut|minuutit|minuuttia|minuutti|分|分钟|分鐘|분|دقيقة|دقائق|นาที|דקות|דקה|dakika|phút|menit|λεπτό|λεπτά|минута|минуты|минут|минуту|хвилина|хвилини|хвилин",
  ],
  [
    3_600_000,
    "h|hr|hrs|hour|hours|hora|horas|heure|heures|stunde|stunden|ora|ore|uur|uren|timme|timmar|time|timer|tunti|tuntia|小时|小時|時間|时|時|시|시간|ساعة|ساعات|ชั่วโมง|שעות|שעה|saat|giờ|jam|godzina|godziny|godzin|godz|hodina|hodiny|hodin|ώρα|ώρες|óra|час|часа|часов|часу|година|години|годин|годину",
  ],
  [
    DAY_MS,
    "d|day|days|día|días|dia|dias|jour|jours|tag|tagen|giorno|giorni|dag|dagen|dzień|dni|den|dny|dní|天|日|일|يوم|أيام|วัน|ימים|יום|gün|ngày|hari|päivä|päivää|ημέρα|ημέρες|nap|день|дня|дней|дні|днів",
  ],
  [
    604_800_000,
    "w|week|weeks|semana|semanas|semaine|semaines|woche|wochen|settimana|settimane|weken|tydzień|tygodnie|tygodni|týden|týdny|星期|週|周|週間|주|أسبوع|أسابيع|สัปดาห์|שבועות|שבוע|hafta|tuần|minggu|vecka|veckor|uke|uker|εβδομάδα|εβδομάδες|hét|tyg|неделя|недели|недель|неделю|тиждень|тижні|тижнів",
  ],
  [
    30 * DAY_MS,
    "mo|mos|month|months|mes|meses|mois|monat|monaten|mese|mesi|maand|maanden|miesiąc|miesiące|miesięcy|mies|měsíc|měsíce|měsíců|個月|个月|か月|ヶ月|カ月|ケ月|月|개월|달|شهر|أشهر|เดือน|חודשים|חודש|ay|tháng|bulan|månad|månader|kuukausi|kuukautta|μήνας|μήνες|hónap|hónapja|месяц|месяца|месяцев|місяць|місяці|місяців",
  ],
  [
    365 * DAY_MS,
    "y|yr|yrs|year|years|año|años|ano|anos|an|ans|jahr|jahre|jahren|anno|anni|jaar|jaren|rok|lata|lat|latach|lety|let|年|년|해|سنة|سنوات|عام|أعوام|ปี|שנה|שנים|yıl|năm|tahun|år|vuosi|vuotta|χρόνος|χρόνια|év|год|года|годы|лет|году|рік|роки|років|року",
  ],
];

const RELATIVE_UNIT_LOOKUP: ReadonlyMap<string, number> = new Map(
  RELATIVE_UNIT_MS.flatMap(([ms, aliases]) => aliases.split("|").map((alias) => [alias, ms] as const)),
);

const AGO_PREFIXES = [
  "hace",
  "il y a",
  "vor",
  "há",
  "fa",
  "przed",
  "před",
  "πριν",
  "πριν από",
  "לפני",
  "قبل",
  "منذ",
  "for",
  "för",
  "cách đây",
  "yang lalu",
];
const AGO_SUFFIXES = [
  "ago",
  "前",
  "전",
  "назад",
  "тому назад",
  "тому",
  "önce",
  "temu",
  "geleden",
  "sedan",
  "siden",
  "sitten",
  "trước",
  "yang lalu",
  "lalu",
  "ที่แล้ว",
  "fa",
  "atrás",
  "atras",
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function alternation(values: readonly string[]): string {
  return [...values]
    .sort((a, b) => b.length - a.length)
    .map((value) => escapeRegExp(value))
    .join("|");
}

const AGO_PREFIX_SOURCE = alternation(AGO_PREFIXES);
const AGO_SUFFIX_SOURCE = alternation(AGO_SUFFIXES);
const UNIT_ALIAS_SOURCE = alternation(Array.from(RELATIVE_UNIT_LOOKUP.keys()));

const RELATIVE_DURATION_RE = new RegExp(
  `^(?:(${AGO_PREFIX_SOURCE})\\s+)?(\\d+)\\s*(${UNIT_ALIAS_SOURCE})\\.?(?:\\s*(${AGO_SUFFIX_SOURCE}))?$`,
  "iu",
);

const RELATIVE_PREFIX_RE = new RegExp(
  `^(?:(${AGO_PREFIX_SOURCE})\\s+)?(\\d+)\\s*(${UNIT_ALIAS_SOURCE})\\.?(?:\\s*(${AGO_SUFFIX_SOURCE}))?`,
  "iu",
);

function normalizeSpaces(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\u3000/g, " ").replace(/\s+/g, " ").trim();
}

function fullWidthDigitsToAscii(value: string): string {
  return value.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/**
 * Units that are written on their own as a duration without an "ago" word in
 * compact social chrome ("2 h", "3d", "1.2K" is separately rejected).
 * Full localized unit words need an explicit ago marker so a calendar date
 * like "<M月D日>" or "<M月>" is never read as "19 days ago".
 */
const BARE_UNIT_RE =
  /^(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\.?$/i;

interface RelativeMatch {
  ms: number;
  matched: string;
}

/** Number + localized unit at the start of a label, optionally with "ago". */
function matchRelativeDuration(value: string): RelativeMatch | null {
  const plain = fullWidthDigitsToAscii(normalizeSpaces(value));
  if (!plain) return null;
  const match = RELATIVE_DURATION_RE.exec(plain);
  if (!match) return null;
  const hasMarker = Boolean(match[1] ?? match[4]);
  if (!hasMarker && !BARE_UNIT_RE.test(match[3]!)) return null;
  const msPerUnit = RELATIVE_UNIT_LOOKUP.get(match[3]!.toLowerCase());
  if (msPerUnit === undefined) return null;
  const amount = Number(match[2]);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return { ms: amount * msPerUnit, matched: match[0] };
}

/**
 * Leading relative duration, even when engagement copy follows it
 * ("<N>秒前 转赞人数超过90", "hace 2 horas · 12 fotos"). Used by platform
 * adapters that only need the leading timestamp portion of a label.
 */
export function parseLeadingRelativeDuration(
  value: string,
  options: { allowBareUnit?: boolean } = {},
): { ms: number; matched: string } | null {
  const plain = fullWidthDigitsToAscii(normalizeSpaces(value)).replace(/\.$/, "");
  if (!plain) return null;
  const match = RELATIVE_PREFIX_RE.exec(plain);
  if (!match) return null;
  const hasMarker = Boolean(match[1] ?? match[4]);
  if (!hasMarker && !options.allowBareUnit && !BARE_UNIT_RE.test(match[3]!)) return null;
  const msPerUnit = RELATIVE_UNIT_LOOKUP.get(match[3]!.toLowerCase());
  if (msPerUnit === undefined) return null;
  const amount = Number(match[2]);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return { ms: amount * msPerUnit, matched: normalizeSpaces(match[0]) };
}

const JUST_NOW_WORDS = [
  "just now",
  "now",
  "剛剛",
  "刚刚",
  "剛才",
  "刚才",
  "片刻前",
  "たった今",
  "방금",
  "방금 전",
  "ahora mismo",
  "ahora",
  "hace un momento",
  "hace instantes",
  "à l'instant",
  "maintenant",
  "gerade eben",
  "gerade jetzt",
  "jetzt",
  "agora mesmo",
  "agora",
  "adesso",
  "ora",
  "teraz",
  "przed chwilą",
  "только что",
  "сейчас",
  "щойно",
  "зараз",
  "الآن",
  "الان",
  "เมื่อสักครู่",
  "לפני רגע",
  "juuri nyt",
  "nyss",
  "netop",
  "nu",
  "μόλις τώρα",
  "éppen most",
  "vừa xong",
  "baru saja",
  "şimdi",
  "az önce",
];
const JUST_NOW_RE = new RegExp(`^(?:${alternation(JUST_NOW_WORDS)})$`, "iu");

const TODAY_WORDS = [
  "today",
  "hoy",
  "aujourd'hui",
  "aujourd’hui",
  "heute",
  "hoje",
  "oggi",
  "vandaag",
  "dzisiaj",
  "dziś",
  "сегодня",
  "сьогодні",
  "bugün",
  "hôm nay",
  "hari ini",
  "اليوم",
  "วันนี้",
  "今日",
  "今天",
  "오늘",
  "היום",
  "σήμερα",
  "tänään",
  "idag",
  "i dag",
  "dnes",
  "šiandien",
];
const YESTERDAY_WORDS = [
  "yesterday",
  "ayer",
  "hier",
  "gestern",
  "ontem",
  "ieri",
  "gisteren",
  "wczoraj",
  "вчера",
  "вчора",
  "dün",
  "hôm qua",
  "kemarin",
  "أمس",
  "بالأمس",
  "เมื่อวาน",
  "אתמול",
  "eilen",
  "igår",
  "i går",
  "včera",
  "vakar",
  "χθες",
  "tegnap",
  "昨天",
  "昨日",
  "きのう",
  "어제",
];
const DAY_BEFORE_YESTERDAY_WORDS = [
  "day before yesterday",
  "anteayer",
  "antier",
  "avant-hier",
  "vorgestern",
  "anteontem",
  "l'altro ieri",
  "eergisteren",
  "przedwczoraj",
  "позавчера",
  "позавчора",
  "önceki gün",
  "hôm kia",
  "kemarin dulu",
  "أول أمس",
  "เมื่อวานซืน",
  "שלשום",
  "toissapäivänä",
  "förrgår",
  "i förrgår",
  "předevčírem",
  "užvakar",
  "προχθές",
  "tegnapelőtt",
  "前天",
  "一昨日",
  "おととい",
  "그저께",
  "그제",
];

const DAY_OFFSET_WORDS: ReadonlyArray<{ offset: number; words: readonly string[] }> = [
  { offset: 0, words: TODAY_WORDS },
  { offset: 1, words: YESTERDAY_WORDS },
  { offset: 2, words: DAY_BEFORE_YESTERDAY_WORDS },
];

function dayOffsetPattern(): RegExp {
  const all = DAY_OFFSET_WORDS.flatMap((entry) => entry.words as string[]);
  const isCjk = (word: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(word);
  const cjk = all.filter(isCjk);
  const other = all.filter((word) => !isCjk(word));
  return new RegExp(
    `(?:(${alternation(cjk)})|(?:^|[^\\p{L}\\p{N}])(${alternation(other)})(?=$|[^\\p{L}\\p{N}]))`,
    "iu",
  );
}

const DAY_OFFSET_RE = dayOffsetPattern();

const MERIDIEM_PM = /^(?:pm|p\.m\.|post meridiem|下午|午後|오후|مساءً?|م)$/iu;
const MERIDIEM_AM = /^(?:am|a\.m\.|ante meridiem|上午|午前|오전|صباحاً?|ص)$/iu;
const MERIDIEM_SOURCE = alternation([
  "am",
  "a.m.",
  "pm",
  "p.m.",
  "ante meridiem",
  "post meridiem",
  "上午",
  "下午",
  "午前",
  "午後",
  "오전",
  "오후",
  "صباحاً",
  "صباحا",
  "مساءً",
  "مساء",
  "ص",
  "م",
]);
const CLOCK_SOURCE = `(?:(?<![\\p{L}])(${MERIDIEM_SOURCE})\\s*)?(\\d{1,2}):(\\d{2})(?::(\\d{2}))?(?:\\s*(${MERIDIEM_SOURCE})(?![\\p{L}]))?`;
const CLOCK_RE = new RegExp(CLOCK_SOURCE, "iu");
const LEADING_CLOCK_RE = new RegExp(`^\\s*${CLOCK_SOURCE}`, "iu");

function localDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): number | undefined {
  if (![year, month, day, hour, minute].every(Number.isFinite)) return undefined;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return undefined;
  }
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return undefined;
  }
  return date.getTime();
}

interface Clock {
  hour: number;
  minute: number;
  second: number;
}

function parseClock(text: string): Clock | null {
  const match = CLOCK_RE.exec(text);
  if (!match) return null;
  let hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = match[4] ? Number(match[4]) : 0;
  const marker = (match[1] ?? match[5] ?? "").trim();
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute > 59 || second > 59) return null;
  if (marker) {
    if (hour < 1 || hour > 12) return null;
    const pm = MERIDIEM_PM.test(marker);
    const am = MERIDIEM_AM.test(marker);
    if (!pm && !am) return null;
    hour = (hour % 12) + (pm ? 12 : 0);
  }
  if (hour > 23) return null;
  return { hour, minute, second };
}

function clockOffsetMs(clock: Clock | null): number {
  if (!clock) return 0;
  return ((clock.hour * 60 + clock.minute) * 60 + clock.second) * 1000;
}

function startOfLocalDay(now: Date, offsetDays = 0): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetDays, 0, 0, 0, 0).getTime();
}

function fullWidthYearFirst(text: string, now: Date): number | null {
  const re = /(?:^|[^\d])(\d{4})\s*([-/.年년])\s*(\d{1,2})\s*([-/.月월])\s*(\d{1,2})\s*[日일]?(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/;
  const match = re.exec(text);
  if (!match) return null;
  const clock = parseClock(text);
  const hour = match[6] ? Number(match[6]) : clock?.hour ?? 0;
  const minute = match[7] ? Number(match[7]) : clock?.minute ?? 0;
  const second = match[8] ? Number(match[8]) : clock?.second ?? 0;
  const stamp = localDate(
    Number(match[1]),
    Number(match[3]),
    Number(match[5]),
    hour,
    minute,
  );
  if (stamp === undefined) return null;
  return stamp + second * 1000;
}

function twoDigitYearFirst(text: string, now: Date): number | null {
  const re = /(?:^|[^\d])(\d{2})\s*([-/.年년])\s*(\d{1,2})\s*([-/.月월])\s*(\d{1,2})\s*[日일]?(?:\s*(\d{1,2}):(\d{2}))?/;
  const match = re.exec(text);
  if (!match) return null;
  const clock = parseClock(text);
  // Reject an ordinary month-day label: 12-14 must not read as year 2012.
  const year = 2000 + Number(match[1]);
  const stamp = localDate(
    year,
    Number(match[3]),
    Number(match[5]),
    match[6] ? Number(match[6]) : clock?.hour ?? 0,
    match[7] ? Number(match[7]) : clock?.minute ?? 0,
  );
  return stamp ?? null;
}

function yearLast(text: string, now: Date): number | null {
  const re = /(?:^|[^\d])(\d{1,2})\s*([-/.日])\s*(\d{1,2})\s*\2\s*(\d{4})(?:\s*(\d{1,2}):(\d{2}))?/;
  const match = re.exec(text);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[3]);
  const sep = match[2]!;
  let month: number;
  let day: number;
  if (first > 12) {
    day = first;
    month = second;
  } else if (second > 12) {
    month = first;
    day = second;
  } else if (sep === ".") {
    day = first;
    month = second;
  } else {
    month = first;
    day = second;
  }
  const clock = parseClock(text);
  const stamp = localDate(
    Number(match[4]),
    month,
    day,
    match[5] ? Number(match[5]) : clock?.hour ?? 0,
    match[6] ? Number(match[6]) : clock?.minute ?? 0,
  );
  return stamp ?? null;
}

function foldDateWords(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let monthLookupCache: { key: string; lookup: Array<[string, number]> } | null = null;

/**
 * Month names for numeric/locale-independent parsing:
 *  - a static core from ui-vocab (works in tests and pages without locale)
 *  - Intl-generated names for the browser's own languages, so a Dutch or
 *    Thai page gets its month names without adding tables per locale.
 */
function localizedMonthLookup(): Array<[string, number]> {
  const locales: string[] = [];
  if (typeof document !== "undefined" && document.documentElement.lang) {
    locales.push(document.documentElement.lang);
  }
  if (typeof navigator !== "undefined") {
    if (navigator.language) locales.push(navigator.language);
    for (const language of navigator.languages ?? []) locales.push(language);
  }
  const key = Array.from(new Set(locales)).join("|");
  if (monthLookupCache?.key === key) return monthLookupCache.lookup;

  const names = new Map<string, number>();
  MONTH_NAMES.forEach((namesForMonth, month) => {
    for (const name of namesForMonth) {
      const folded = foldDateWords(name);
      if (folded.length >= 3 || /^\d+月$/.test(folded)) names.set(folded, month);
    }
  });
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
            const folded = foldDateWords(part.value);
            if (folded.length >= 2) names.set(folded, month);
          }
        } catch {
          // Unknown locale tags simply fall back to the static table.
        }
      }
    }
  }
  const lookup = Array.from(names.entries()).sort((a, b) => b[0].length - a[0].length);
  monthLookupCache = { key, lookup };
  return lookup;
}

function monthNameDate(text: string, now: Date): number | null {
  const folded = ` ${foldDateWords(text)} `;
  for (const [name, month] of localizedMonthLookup()) {
    const token = ` ${name} `;
    const index = folded.indexOf(token);
    if (index === -1) continue;
    const before = folded.slice(0, index);
    const after = folded.slice(index + token.length);
    const numbers = (part: string) =>
      Array.from(part.matchAll(/\d+/g), (match) => Number(match[0]));
    const beforeNumbers = numbers(before);
    const afterNumbers = numbers(after);
    const year =
      [...beforeNumbers, ...afterNumbers].find((value) => value >= 1000 && value <= 2200) ??
      now.getFullYear();
    const candidates = [...beforeNumbers, ...afterNumbers].filter(
      (value) => value >= 1 && value <= 31 && value !== year,
    );
    if (candidates.length === 0) continue;
    const day = candidates[candidates.length - 1]!;
    let stamp = localDate(year, month + 1, day, 0, 0);
    if (stamp === undefined) continue;
    if (![...beforeNumbers, ...afterNumbers].some((value) => value >= 1000)) {
      // A month/day label without a year belongs to the most recent year.
      if (stamp > now.getTime() + DAY_MS) {
        const previous = localDate(year - 1, month + 1, day, 0, 0);
        if (previous !== undefined) stamp = previous;
      }
    }
    const clock = parseClock(text);
    return stamp + clockOffsetMs(clock);
  }
  return null;
}

function shortNumericDate(text: string, now: Date): number | null {
  const re = /(?:^|[^\d])(\d{1,2})\s*[-/.月월]\s*(\d{1,2})\s*[日일]?(?:\s*(\d{1,2}):(\d{2}))?/;
  const match = re.exec(text);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  let month: number;
  let day: number;
  if (first > 12) {
    day = first;
    month = second;
  } else if (second > 12) {
    month = first;
    day = second;
  } else {
    // Default to month-day (existing Weibo/Xiaohongshu labels such as 12-11).
    month = first;
    day = second;
  }
  const clock = parseClock(text);
  const hour = match[3] ? Number(match[3]) : clock?.hour ?? 0;
  const minute = match[4] ? Number(match[4]) : clock?.minute ?? 0;
  let stamp = localDate(now.getFullYear(), month, day, hour, minute);
  if (stamp !== undefined && stamp > now.getTime() + DAY_MS) {
    stamp = localDate(now.getFullYear() - 1, month, day, hour, minute);
  }
  return stamp ?? null;
}

function isBareNumeric(text: string): boolean {
  return /^[\d\s.,+\-]+$/.test(text);
}

/**
 * Parse a visible date/time label from any supported interface language.
 *
 * Returns epoch milliseconds, or null when the label is not a date. Accepts:
 *  - relative labels in ~35 languages: "3 hours ago", "hace 2 h", "3時間前"
 *  - calendar-day words with optional clock: "昨天 <time>", "Yesterday at 14:02"
 *  - numeric absolute dates: <YYYY-MM-DD>, <YYYY年M月D日>, 01.05.prior, 12-11
 *  - localized month names through the static table and Intl
 */
export function parseLocalizedDate(
  raw: string | null | undefined,
  now = new Date(),
): number | null {
  const text = stripDateMetadataPrefix(fullWidthDigitsToAscii(normalizeSpaces(raw ?? "")));
  if (!text || text.length > 120) return null;

  // ISO timestamps with an explicit offset are absolute instants, not local
  // wall-clock values; Date.parse handles the offset correctly.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return parsed;
  }

  if (JUST_NOW_RE.test(text)) return now.getTime();

  // Calendar-day words ("today", "yesterday", "前天") with optional clock.
  const dayWord = DAY_OFFSET_RE.exec(text);
  if (dayWord) {
    const word = (dayWord[1] ?? dayWord[2])!;
    const entry = DAY_OFFSET_WORDS.find((candidate) =>
      candidate.words.some((item) => foldDateWords(item) === foldDateWords(word)),
    );
    if (entry) {
      const clock = parseClock(text);
      return startOfLocalDay(now, entry.offset) + clockOffsetMs(clock);
    }
  }

  // Absolute numeric forms win over relative parsing: "<M月D日>" is a date,
  // not "19 months/days ago".
  const yearFirst = fullWidthYearFirst(text, now);
  if (yearFirst !== null) return yearFirst;
  const twoDigit = twoDigitYearFirst(text, now);
  if (twoDigit !== null) return twoDigit;
  const dmY = yearLast(text, now);
  if (dmY !== null) return dmY;
  const namedMonth = monthNameDate(text, now);
  if (namedMonth !== null) return namedMonth;
  const short = shortNumericDate(text, now);
  if (short !== null) return short;

  // Relative durations ("<N> 小時前", "hace 2 horas", "2h") at the start of the
  // label. We only accept the leading duration, matching how platform labels
  // append engagement copy or view counts after the age.
  const relative = parseLeadingRelativeDuration(text);
  if (relative) return now.getTime() - relative.ms;

  if (isBareNumeric(text)) return null;

  // Fallback for RFC/English formats Date.parse understands but our explicit
  // tables do not (e.g. "Tuesday, <D Mon YYYY> at <time>"). Guarded so narrative
  // or a bare year fragment cannot become a timestamp by accident.
  if (/\d{4}/.test(text) && /\p{L}/u.test(text)) {
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Drop a localized "Published / Edited / 发布于" prefix before date parsing. */
export function stripDateMetadataPrefix(raw: string): string {
  return normalizeSpaces(raw).replace(DATE_METADATA_PREFIX_RE, "").trim();
}

/**
 * True when `label` is a number + duration unit in any supported UI language
 * (e.g. "2 h", "hace 2 h", "3時間前", "2 天前"). Does not accept full dates,
 * so callers can use it as a gate before an absolute-date parser.
 */
export function isRelativeTimeText(label: string): boolean {
  const raw = normalizeSpaces(label);
  // Compact engagement magnitudes ("17M", "1.2K", "3B") are counts, not
  // minutes/months. Only the uppercase suffix spelling is a magnitude in the
  // supported UIs, so a lowercase relative label ("2m", "3h") still passes.
  if (/^\d+(?:[.,]\d+)?\s*[KMBW]$/.test(raw)) return false;
  const value = raw.toLowerCase();
  if (!value) return false;
  if (
    /^\d+\s*(?:s|m|h|d|w|y|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|week|weeks|year|years)\.?(?:\s*ago)?$/.test(
      value,
    )
  ) {
    return true;
  }
  return matchRelativeDuration(value) !== null;
}

/** True when a label ends with a localized "ago" word from the shared table. */
export function hasAgoMarker(label: string): boolean {
  return new RegExp(`(?:${AGO_SUFFIX_SOURCE})\\.?$`, "iu").test(normalizeSpaces(label));
}

/** Parse labels such as "2 h", "3d", "Yesterday at 14:02". */
export function parseRelativeTime(label: string, now = new Date()): number | null {
  const raw = normalizeSpaces(label);
  // See isRelativeTimeText: "17M" is a view count, not 17 minutes.
  if (/^\d+(?:[.,]\d+)?\s*[KMBW]$/.test(raw)) return null;
  const value = raw.toLowerCase();
  if (!value) return null;

  if (JUST_NOW_RE.test(raw)) return now.getTime();

  const duration = matchRelativeDuration(raw);
  if (duration) return now.getTime() - duration.ms;

  // Only an exact compact clock-hour token. A composite accessibility label
  // such as "4 h, Hace 4 horas, ver publicación" starts with "4 h" but is
  // not "right now"; returning `now` here turned every such age into the
  // page-load time.
  if (/^\d{1,2}\s*(?:h|hr|hour)\.?$/.test(value)) return now.getTime();

  const dayWord = DAY_OFFSET_RE.exec(raw);
  if (dayWord) {
    const word = (dayWord[1] ?? dayWord[2])!;
    const entry = DAY_OFFSET_WORDS.find((candidate) =>
      candidate.words.some((item) => foldDateWords(item) === foldDateWords(word)),
    );
    if (entry) {
      const clock = parseClock(raw);
      return clock
        ? startOfLocalDay(now, entry.offset) + clockOffsetMs(clock)
        : now.getTime() - entry.offset * DAY_MS;
    }
  }

  // A bare number is an engagement count or a date fragment, never a date.
  // `Date.parse of a bare number` can treat it as a year, which made
  // Facebook reaction totals masquerade as posting times.
  if (isBareNumeric(value)) return null;

  const parsed = Date.parse(label);
  return Number.isNaN(parsed) ? null : parsed;
}

const LEADING_JUST_NOW_RE = new RegExp(`^(${alternation(JUST_NOW_WORDS)})(?=$|[^\\p{L}])`, "iu");
const LEADING_NUMERIC_DATE_RE =
  /^(?:\d{4}\s*[-/.年년]\s*\d{1,2}\s*[-/.月월]\s*\d{1,2}\s*[日일]?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}\s*[-/.月월]\s*\d{1,2}\s*[日일]?(?:\s+\d{1,2}:\d{2})?)/;

/**
 * Extract just the date/time phrase at the start of a longer label, dropping
 * platform engagement copy and keeping the visible `postedLabel` compact.
 * Language knowledge stays in the shared tables above.
 */
export function leadingTimeLabel(raw: string): string | null {
  const text = normalizeSpaces(raw).replace(/^[·•]\s*/, "");
  if (!text) return null;

  // Absolute numeric dates win over a short prefix that could look like a
  // duration ("<M月D日>" must not stop at "<M月>").
  const numeric = LEADING_NUMERIC_DATE_RE.exec(text);
  if (numeric) return numeric[0];

  // Uppercase K/M/B/W are compact engagement magnitudes ("17M views"), never
  // a leading duration. Lowercase "17m" / "17m ago" still parses as minutes.
  const magnitudePrefix = /^\d+(?:[.,]\d+)?\s*[KMBW](?=$|[^A-Za-z])/.test(text);
  const relative = magnitudePrefix
    ? null
    : parseLeadingRelativeDuration(text, { allowBareUnit: true });
  if (relative) return relative.matched;

  const justNow = LEADING_JUST_NOW_RE.exec(text);
  if (justNow) return justNow[0];

  const dayWord = DAY_OFFSET_RE.exec(text);
  if (dayWord && dayWord.index === 0) {
    const rest = text.slice(dayWord[0].length);
    const clock = LEADING_CLOCK_RE.exec(rest);
    return clock ? `${dayWord[0]} ${clock[0].trim()}` : dayWord[0];
  }
  return null;
}

const NUMERIC_DATE_LABEL_RE =
  /^(?:(?:\d{4}|\d{2})\s*[-/.年년]\s*\d{1,2}\s*[-/.月월]\s*\d{1,2}\s*[日일]?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}\s*[-/.日]\s*\d{1,2}\s*[-/.日]\s*\d{4}(?:\s+\d{1,2}:\d{2})?|\d{1,2}\s*[-/.月월]\s*\d{1,2}\s*[日일]?(?:\s+\d{1,2}:\d{2})?)$/;

/**
 * True only when the whole line is a readable timestamp label (not a caption
 * that merely mentions a month or a date). Used to reject metadata lines in
 * fallback text scraping and to recognise profile/date rows.
 */
export function isLocalizedDateLabel(raw: string, now = new Date()): boolean {
  const text = stripDateMetadataPrefix(normalizeSpaces(raw).replace(/^[·•]\s*/, ""));
  if (!text || text.length > 48) return false;
  if (JUST_NOW_RE.test(text)) return true;
  const leading = leadingTimeLabel(text);
  if (leading && leading.length === text.length) return true;
  if (NUMERIC_DATE_LABEL_RE.test(text)) return parseLocalizedDate(text, now) !== null;
  // Month-name labels are validated by the full parser, then kept to short
  // date-like token sequences so prose ("I met 5 friends in May") is not a date.
  if (!/\d/.test(text) || !/\p{L}/u.test(text)) return false;
  if (/[.!?。！？;；]/.test(text.replace(/\.(?=\s|$)/g, ""))) return false;
  const tokens = text.split(/\s+/);
  if (tokens.length > 5) return false;
  return parseLocalizedDate(text, now) !== null;
}

/**
 * True when the text contains a month name in any static or browser locale.
 * Used by social adapters that separate a clock/date line from author or
 * engagement chrome without hardcoding English month abbreviations.
 */
export function hasMonthName(raw: string): boolean {
  const folded = ` ${foldDateWords(normalizeSpaces(raw))} `;
  if (folded.trim().length === 0) return false;
  return localizedMonthLookup().some(([name]) => {
    if (!name) return false;
    return folded.includes(` ${name} `);
  });
}

/**
 * True when a short anchor label is a date/time (not prose that merely
 * mentions a month). Accepts compact relative labels such as "1h", localized
 * relative ages, weekday/day words, numeric dates and localized month dates.
 */
export function isTimestampTimeLabel(raw: string, now = new Date()): boolean {
  const text = normalizeSpaces(raw);
  if (!text || text.length > 64) return false;
  const leading = leadingTimeLabel(text);
  if (leading && leading.length === text.length) return true;
  if (isRelativeTimeText(text)) return true;
  if (!/\d/.test(text)) return false;
  if (!hasMonthName(text) && !/[：:./\-年月日]/.test(text)) return false;
  // Keep the token budget small: a timestamp anchor is a date label, not a
  // caption that happens to include a month and a number.
  const tokens = text.split(/\s+/);
  if (tokens.length > 8) return false;
  if (/[!?。！？;；]/.test(text)) return false;
  return parseLocalizedDate(text, now) !== null;
}

/**
 * Broad, language-neutral gate for "this short text might be a time label".
 * Used before expensive parsing when scanning fallback DOM nodes. It accepts
 * any digit-bearing label plus localized relative/day words and month names,
 * and leaves the final decision to parseLocalizedDate().
 */
export function hasTimeCue(raw: string): boolean {
  const text = normalizeSpaces(raw);
  if (!text) return false;
  if (/\d/.test(text)) return true;
  if (JUST_NOW_RE.test(text) || DAY_OFFSET_RE.test(text)) return true;
  if (hasAgoMarker(text) || hasMonthName(text)) return true;
  return isRelativeTimeText(text);
}

export { DAY_MS, RELATIVE_UNIT_MS, localDate, foldDateWords, parseClock };
