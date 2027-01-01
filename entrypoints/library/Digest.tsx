import { useMemo, useState } from "react";
import type { CapturedPost } from "@/lib/types";
import { PLATFORMS, platformLabel } from "@/lib/platforms";
import { authorInitials } from "@/lib/author";
import { useAgo } from "@/lib/ui/hooks";
import { useLocale, type MessageKey, type TranslateVars } from "@/lib/i18n";
import { ArrowLeftIcon } from "@/lib/ui/icons";
import { buildDigest, type DigestData } from "./helpers";
import "./digest-templates.css";

const RANGES = [7, 30] as const;

/** Sunday-first, to match Date#getDay(). */
const WEEKDAY_KEYS = [
  "library.weekday.sun",
  "library.weekday.mon",
  "library.weekday.tue",
  "library.weekday.wed",
  "library.weekday.thu",
  "library.weekday.fri",
  "library.weekday.sat",
] as const;

/** The chart grid starts on Monday. */
const WEEK_HEADER_KEYS = [
  "library.weekday.mon",
  "library.weekday.tue",
  "library.weekday.wed",
  "library.weekday.thu",
  "library.weekday.fri",
  "library.weekday.sat",
  "library.weekday.sun",
] as const;

function parseDay(day: string): Date | null {
  const parts = day.split("-").map(Number);
  if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return null;
  const date = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDay(day: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  const date = parseDay(day);
  if (!date) return day;
  return date.toLocaleDateString(locale, options);
}

/** Keep a formatted date from splitting across lines inside the summary. */
function keepTogether(text: string): string {
  return Array.from(text).join("\u2060");
}

function weekdayOf(day: string): number {
  return parseDay(day)?.getDay() ?? 0;
}

function postExcerpt(post: CapturedPost, noText: string, max = 190): string {
  const text = (post.text ?? "").replace(/\s+/g, " ").trim();
  if (!text) return noText;
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

type DigestProps = {
  posts: CapturedPost[];
  onBack: () => void;
  onOpenPost: (post: CapturedPost) => void;
  onSelectTag: (tag: string) => void;
};

type DayChartProps = {
  spark: DigestData["perDay"];
  days: number;
  locale: string;
  t: (key: MessageKey, vars?: TranslateVars) => string;
};

/**
 * One frameless 7-column chart. Seven days read left to right as a single
 * row; thirty days wrap into a Monday-first calendar of bars. Only the
 * busiest day(s) carry a printed number — the rest are one focus stop each
 * with the day and count spelled out for assistive tech.
 */
function DayChart({ spark, days, locale, t }: DayChartProps) {
  const max = spark.reduce((top, bucket) => Math.max(top, bucket.count), 0);
  const week = days <= 7;
  const pad = week || !spark[0] ? 0 : (weekdayOf(spark[0].day) + 6) % 7;

  return (
    <div className="dg-chartwrap">
      {week ? null : (
        <div className="dg-weekdays" aria-hidden="true">
          {WEEK_HEADER_KEYS.map((key) => (
            <span key={key}>{t(key)}</span>
          ))}
        </div>
      )}
      <ol
        className={`dg-chart ${week ? "dg-chart--week" : "dg-chart--month"}`}
        aria-label={t("library.digest.chartAria", { days })}
      >
        {Array.from({ length: pad }, (_, index) => (
          <li key={`pad-${index}`} className="dg-pad" aria-hidden="true" />
        ))}
        {spark.map((bucket) => {
          const isPeak = max > 0 && bucket.count === max;
          const label = t("library.digest.barTitle", {
            day: formatDay(bucket.day, locale, { month: "long", day: "numeric" }),
            count: bucket.count,
          });
          return (
            <li
              key={bucket.day}
              className={`dg-day${bucket.count === 0 ? " is-empty" : ""}${isPeak ? " is-peak" : ""}`}
            >
              <span className="dg-hit" role="img" tabIndex={0} aria-label={label} data-tip={label}>
                <span className="dg-peak" aria-hidden="true">
                  {isPeak ? bucket.count.toLocaleString() : ""}
                </span>
                <span className="dg-barslot" aria-hidden="true">
                  <span
                    className="dg-bar"
                    style={{
                      height: bucket.count === 0 ? "1px" : `${Math.max(2, (bucket.count / max) * 100)}%`,
                    }}
                  />
                </span>
              </span>
              {week ? (
                <span className="dg-wd" aria-hidden="true">
                  {t(WEEKDAY_KEYS[weekdayOf(bucket.day)]!)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Local-only activity digest: last 7 or 30 days of kept posts. */
export function Digest({ posts, onBack, onOpenPost, onSelectTag }: DigestProps) {
  const ago = useAgo();
  const { t, locale } = useLocale();
  const [days, setDays] = useState<(typeof RANGES)[number]>(7);
  const digest = useMemo<DigestData>(() => buildDigest(posts, days), [posts, days]);

  const spark = digest.perDay;
  const first = spark[0];
  const last = spark[spark.length - 1];
  const perDay = digest.total / days;
  const busiest = digest.busiest;

  // Emphasise the numbers in the summary without splitting the sentence into
  // locale-specific fragments: pass sentinels through t(), then split.
  const MARK = "\u0000";
  const summaryKey: MessageKey = digest.total === 1 ? "library.digest.summaryOne" : "library.digest.summary";
  const summary = busiest
    ? t(summaryKey, {
        days,
        day: keepTogether(formatDay(busiest.day, locale, { month: "long", day: "numeric" })),
        count: `${MARK}${digest.total.toLocaleString()}${MARK}`,
        peak: `${MARK}${busiest.count.toLocaleString()}${MARK}`,
      })
    : "";

  return (
    <div className="dg">
      <header className="dg-head">
        <button type="button" className="btn btn-sm btn-ghost dg-back" onClick={onBack}>
          <ArrowLeftIcon /> {t("library.digest.back")}
        </button>
        <div className="dg-toprow">
          <div>
            <h1 className="dg-title">{t("library.nav.digest")}</h1>
          </div>
          <div className="ui-segmented dg-seg" role="group" aria-label={t("library.digest.rangeAria")}>
            {RANGES.map((range) => (
              <button
                key={range}
                type="button"
                className={days === range ? "is-active" : ""}
                aria-pressed={days === range}
                onClick={() => setDays(range)}
              >
                {t("library.digest.days", { count: range })}
              </button>
            ))}
          </div>
        </div>
      </header>

      {digest.total === 0 ? (
        <p className="dg-empty">{t("library.digest.emptyYet", { days })}</p>
      ) : summary ? (
        <p className="dg-line">
          {summary.split(MARK).map((part, index) => (index % 2 === 1 ? <b key={index}>{part}</b> : part))}
        </p>
      ) : null}

      {digest.resurfaced.length > 0 ? (
        <section className="dg-section" aria-labelledby="digest-resurfaced-title">
          <div className="dg-sec-head">
            <h2 className="dg-sec-title" id="digest-resurfaced-title">
              {t("library.digest.resurfacedTitle")}
            </h2>
            <p className="dg-note">{t("library.digest.resurfacedHint")}</p>
          </div>
          <div className="dg-quotes">
            {digest.resurfaced.map((post) => (
              <blockquote key={post.id} className="dg-q">
                <button type="button" className="dg-qbtn" onClick={() => onOpenPost(post)}>
                  <span className="dg-qtext">{postExcerpt(post, t("library.common.noText"), 160)}</span>
                  <span className="dg-qmeta">
                    <span
                      className="dg-dot"
                      style={{ background: PLATFORMS[post.platform].tint }}
                      aria-hidden="true"
                    />
                    <span>{post.author.handle ? `@${post.author.handle}` : post.author.name || t("library.common.unknown")}</span>
                    <span aria-hidden="true">·</span>
                    <span>{platformLabel(post.platform)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{ago(post.capturedAt)}</span>
                  </span>
                </button>
              </blockquote>
            ))}
          </div>
        </section>
      ) : null}

      {digest.total > 0 ? (
        <>
          <section className="dg-section dg-panel dg-activity" aria-labelledby="digest-activity-title">
            <h2 className="dg-sec-title" id="digest-activity-title">
              {t("library.digest.perDayTitle")}
            </h2>
            <DayChart spark={spark} days={days} locale={locale} t={t} />
            <div className="dg-chartfoot">
              <span>
                {first && last
                  ? `${formatDay(first.day, locale, { month: "short", day: "numeric" })} – ${formatDay(last.day, locale, { month: "short", day: "numeric" })}`
                  : "—"}
              </span>
              <span>
                {t("library.digest.perDay", {
                  count: perDay >= 1 ? perDay.toFixed(1) : perDay.toFixed(2),
                })}
              </span>
            </div>
          </section>

          <div className="dg-cols">
            <section className="dg-col" aria-labelledby="digest-platforms-title">
              <h2 className="dg-sec-title" id="digest-platforms-title">
                {t("library.digest.topPlatforms")}
              </h2>
              <ul className="dg-list">
                {digest.platforms.map(({ platform, count }) => (
                  <li className="dg-row" key={platform}>
                    <span
                      className="dg-dot"
                      style={{ background: PLATFORMS[platform].tint }}
                      aria-hidden="true"
                    />
                    <span className="dg-rowname">{platformLabel(platform)}</span>
                    <span className="dg-rowcount">{count.toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="dg-col" aria-labelledby="digest-authors-title">
              <h2 className="dg-sec-title" id="digest-authors-title">
                {t("library.digest.topAuthors")}
              </h2>
              <ul className="dg-list">
                {digest.authors.map((author) => (
                  <li className="dg-row" key={author.key}>
                    {author.avatar ? (
                      <img
                        className="dg-ava"
                        src={author.avatar}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span className="dg-ava" aria-hidden="true">
                        {authorInitials(author.name)}
                      </span>
                    )}
                    <span className="dg-rowname" title={author.handle ? `@${author.handle}` : author.name}>
                      {author.name}
                    </span>
                    <span className="dg-rowcount">{author.count.toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="dg-col" aria-labelledby="digest-tags-title">
              <h2 className="dg-sec-title" id="digest-tags-title">
                {t("library.digest.topTags")}
              </h2>
              <p className="dg-note">{t("library.digest.tagTotal", { count: digest.tagTotal.toLocaleString() })}</p>
              {digest.tags.length === 0 ? (
                <p className="dg-quiet">{t("library.digest.noTags")}</p>
              ) : (
                <ul className="dg-list">
                  {digest.tags.map(({ tag, count }) => (
                    <li key={tag}>
                      <button type="button" className="dg-row dg-rowbtn" onClick={() => onSelectTag(tag)}>
                        <span className="dg-rowname">
                          <span className="dg-taghash">#</span>
                          {tag}
                        </span>
                        <span className="dg-rowcount">{count.toLocaleString()}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
