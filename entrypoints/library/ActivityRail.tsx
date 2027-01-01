import { useEffect, useMemo, useState } from "react";
import type { DayCount } from "@/lib/types";
import { useLocale } from "@/lib/i18n";
import { postCountLabel } from "./helpers";

const WEEKDAYS = [
  "library.weekday.mon",
  "library.weekday.tue",
  "library.weekday.wed",
  "library.weekday.thu",
  "library.weekday.fri",
  "library.weekday.sat",
  "library.weekday.sun",
] as const;

const LOCALE_TAGS: Record<string, string> = {
  en: "en-US",
  "zh-Hant": "zh-HK",
  "zh-Hans": "zh-CN",
};

function isoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function parseIsoDay(day: string | null): Date | null {
  if (!day) return null;
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return null;
  const parsed = new Date(year, month - 1, date);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function firstOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

/**
 * A month calendar of capture activity. Each day carries its post count;
 * clicking a day narrows the archive to it, which is the fastest answer to
 * "it was a few days ago". The cursor can page backwards through any month.
 */
export default function ActivityRail({
  buckets,
  selectedDay,
  onSelectDay,
}: {
  buckets: DayCount[];
  selectedDay: string | null;
  onSelectDay: (day: string | null) => void;
}) {
  const { t, locale } = useLocale();
  const today = useMemo(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  }, []);
  const [month, setMonth] = useState<Date>(() => firstOfMonth(parseIsoDay(selectedDay) ?? today));

  // A day chosen from outside (URL, replay, back/forward) moves the cursor.
  useEffect(() => {
    const selected = parseIsoDay(selectedDay);
    if (selected) setMonth(firstOfMonth(selected));
  }, [selectedDay]);

  const counts = useMemo(() => new Map(buckets.map((bucket) => [bucket.day, bucket.count])), [buckets]);
  const max = useMemo(() => Math.max(1, ...buckets.map((bucket) => bucket.count)), [buckets]);

  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const isCurrentMonth = year === today.getFullYear() && monthIndex === today.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const lead = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
  const monthLabel = month.toLocaleDateString(LOCALE_TAGS[locale], { month: "long", year: "numeric" });
  const todayDay = isoDay(today);

  const cells: Array<{ date: Date; day: string; count: number; future: boolean } | null> = [];
  for (let i = 0; i < lead; i += 1) cells.push(null);
  for (let date = 1; date <= daysInMonth; date += 1) {
    const value = new Date(year, monthIndex, date);
    const day = isoDay(value);
    cells.push({ date: value, day, count: counts.get(day) ?? 0, future: value.getTime() > today.getTime() });
  }
  while (cells.length % 7 !== 0) cells.push(null);

  const level = (count: number): number => {
    if (count <= 0) return 0;
    return Math.max(1, Math.min(4, Math.ceil((count / max) * 4)));
  };

  return (
    <div className="calendar">
      <div className="calendar-head">
        <span className="side-section-title">{t("library.calendar.title")}</span>
        {selectedDay ? (
          <button type="button" className="link-btn" onClick={() => onSelectDay(null)}>
            {t("library.common.clear")}
          </button>
        ) : null}
      </div>
      <div className="calendar-month-row">
        <button
          className="icon-btn icon-btn-sm calendar-nav"
          onClick={() => setMonth(new Date(year, monthIndex - 1, 1))}
          aria-label={t("library.calendar.prev")}
          title={t("library.calendar.prev")}
        >
          ‹
        </button>
        <button
          className="link-btn calendar-month"
          onClick={() => setMonth(firstOfMonth(today))}
          title={t("library.calendar.today")}
          aria-label={monthLabel}
        >
          {monthLabel}
        </button>
        <button
          className="icon-btn icon-btn-sm calendar-nav"
          onClick={() => setMonth(new Date(year, monthIndex + 1, 1))}
          aria-label={t("library.calendar.next")}
          title={t("library.calendar.next")}
          disabled={isCurrentMonth}
        >
          ›
        </button>
      </div>
      <div className="calendar-weekdays" aria-hidden="true">
        {WEEKDAYS.map((labelKey) => (
          <span key={labelKey}>{t(labelKey)}</span>
        ))}
      </div>
      <div className="calendar-grid" role="group" aria-label={t("library.calendar.aria")}>
        {cells.map((cell, index) => {
          if (!cell) return <span key={`blank-${index}`} className="calendar-blank" aria-hidden="true" />;
          const label = cell.date.toLocaleDateString(LOCALE_TAGS[locale], {
            weekday: "short",
            day: "numeric",
            month: "short",
          });
          const selected = selectedDay === cell.day;
          return (
            <button
              key={cell.day}
              className={`calendar-cell level-${level(cell.count)}${selected ? " is-selected" : ""}${
                cell.day === todayDay ? " is-today" : ""
              }`}
              disabled={cell.future}
              onClick={() => onSelectDay(selected ? null : cell.day)}
              title={`${label} · ${postCountLabel(cell.count)}`}
              aria-label={`${label}, ${postCountLabel(cell.count)}`}
              aria-pressed={selected}
            >
              <span className="calendar-day">{cell.date.getDate()}</span>
              {cell.count > 0 ? <span className="calendar-count">{cell.count > 999 ? "999+" : cell.count}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
