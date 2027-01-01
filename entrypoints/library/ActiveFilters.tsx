import type { AdFilter, ForumFilter, MediaFilter } from "@/lib/search";
import type { Platform, PostKind } from "@/lib/types";
import { PLATFORMS, platformLabel } from "@/lib/platforms";
import { useLocale, type MessageKey } from "@/lib/i18n";
import { CloseIcon } from "@/lib/ui/icons";
import { AD_OPTIONS, FORUM_OPTIONS, KIND_OPTIONS, MEDIA_OPTIONS } from "./FilterPanel";

type Author = { key: string; name: string };

export type ActiveFiltersProps = {
  platformFilter: Platform[];
  onTogglePlatform: (platform: Platform) => void;
  authorFilter: string[];
  authors: Author[];
  onToggleAuthor: (key: string) => void;
  kind: PostKind | "all";
  onKind: (kind: PostKind | "all") => void;
  media: MediaFilter;
  onMedia: (media: MediaFilter) => void;
  ad: AdFilter;
  onAd: (ad: AdFilter) => void;
  forum: ForumFilter;
  onForum: (forum: ForumFilter) => void;
  savedOnly: boolean;
  onSavedOnly: (value: boolean) => void;
  tag: string | null;
  onTag: (tag: string | null) => void;
  quotedOnly: boolean;
  onQuotedOnly: (value: boolean) => void;
  taggedOnly: boolean;
  onTaggedOnly: (value: boolean) => void;
  dateFrom: string;
  dateTo: string;
  onDateRange: (from: string, to: string) => void;
  selectedDay: string | null;
  onSelectDay: (day: string | null) => void;
  since: number | null;
  onClearSince: () => void;
  quotedByIds: string[] | null;
  onClearQuotedBy: () => void;
  onClearAll: () => void;
};

type Chip = {
  key: string;
  label: string;
  type: MessageKey;
  dot?: string;
  onRemove: () => void;
};

function formatDay(day: string, locale: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}

/**
 * Everything currently narrowing the view, on one removable line right under
 * the toolbar. Each chip mirrors one count in `activeFilters`; removing it
 * changes only that condition, and "Clear all" resets conditions without
 * touching the search text, sort or current layout.
 */
export default function ActiveFilters(props: ActiveFiltersProps) {
  const { t, locale } = useLocale();
  const chips: Chip[] = [];

  for (const platform of props.platformFilter) {
    const label = platformLabel(platform);
    chips.push({
      key: `platform:${platform}`,
      label,
      type: "library.filter.type.platform",
      dot: PLATFORMS[platform].tint,
      onRemove: () => props.onTogglePlatform(platform),
    });
  }

  for (const key of props.authorFilter) {
    const author = props.authors.find((entry) => entry.key === key);
    chips.push({
      key: `author:${key}`,
      label: author?.name || key,
      type: "library.filter.type.author",
      onRemove: () => props.onToggleAuthor(key),
    });
  }

  if (props.kind !== "all") {
    const option = KIND_OPTIONS.find((entry) => entry.value === props.kind);
    if (option) {
      chips.push({
        key: "kind",
        label: t(option.labelKey),
        type: "library.filter.type.format",
        onRemove: () => props.onKind("all"),
      });
    }
  }
  if (props.media !== "any") {
    const option = MEDIA_OPTIONS.find((entry) => entry.value === props.media);
    if (option) {
      chips.push({
        key: "media",
        label: t(option.labelKey),
        type: "library.filter.type.media",
        onRemove: () => props.onMedia("any"),
      });
    }
  }
  if (props.ad !== "any") {
    const option = AD_OPTIONS.find((entry) => entry.value === props.ad);
    if (option) {
      chips.push({
        key: "ad",
        label: t(option.labelKey),
        type: "library.filter.type.ad",
        onRemove: () => props.onAd("any"),
      });
    }
  }
  if (props.forum !== "any") {
    const option = FORUM_OPTIONS.find((entry) => entry.value === props.forum);
    if (option) {
      chips.push({
        key: "forum",
        label: t(option.labelKey),
        type: "library.filter.type.forum",
        onRemove: () => props.onForum("any"),
      });
    }
  }
  if (props.savedOnly) {
    chips.push({
      key: "saved",
      label: t("library.badge.saved"),
      type: "library.filter.type.status",
      onRemove: () => props.onSavedOnly(false),
    });
  }
  if (props.quotedOnly) {
    chips.push({
      key: "quoted",
      label: t("library.filter.quoted"),
      type: "library.filter.type.status",
      onRemove: () => props.onQuotedOnly(false),
    });
  }
  if (props.taggedOnly) {
    chips.push({
      key: "tagged",
      label: t("library.filter.tagged"),
      type: "library.filter.type.status",
      onRemove: () => props.onTaggedOnly(false),
    });
  }
  if (props.tag) {
    chips.push({
      key: "tag",
      label: `#${props.tag}`,
      type: "library.filter.type.tag",
      onRemove: () => props.onTag(null),
    });
  }
  if (props.dateFrom || props.dateTo) {
    const from = props.dateFrom ? formatDay(props.dateFrom, locale) : null;
    const to = props.dateTo ? formatDay(props.dateTo, locale) : null;
    const label = from && to ? `${from} – ${to}` : from ? `${t("library.filter.from")} ${from}` : `${t("library.filter.to")} ${to}`;
    chips.push({
      key: "dates",
      label,
      type: "library.filter.type.date",
      onRemove: () => props.onDateRange("", ""),
    });
  }
  if (props.selectedDay) {
    chips.push({
      key: "day",
      label: formatDay(props.selectedDay, locale),
      type: "library.filter.type.date",
      onRemove: () => props.onSelectDay(null),
    });
  }
  if (props.since) {
    chips.push({
      key: "since",
      label: t("library.filter.sinceLastVisit"),
      type: "library.filter.type.time",
      onRemove: props.onClearSince,
    });
  }
  if (props.quotedByIds) {
    chips.push({
      key: "quotes-of",
      label: t("library.filter.quotedBy"),
      type: "library.filter.type.relation",
      onRemove: props.onClearQuotedBy,
    });
  }

  if (chips.length === 0) return null;

  return (
    <div className="active-filters" role="group" aria-label={t("library.filter.activeAria")}>
      <ul className="active-filters-list">
        {chips.map((chip) => {
          const typeLabel = t(chip.type);
          const spokenLabel = `${typeLabel}: ${chip.label}`;
          return (
            <li key={chip.key}>
              <button
                type="button"
                className="active-filter"
                onClick={chip.onRemove}
                title={t("library.filter.remove", { label: spokenLabel })}
                aria-label={t("library.filter.remove", { label: spokenLabel })}
              >
                {chip.dot ? <span className="active-filter-dot" style={{ background: chip.dot }} aria-hidden="true" /> : null}
                <span className="active-filter-type">{typeLabel}</span>
                <span className="active-filter-label">{chip.label}</span>
                <CloseIcon aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="link-btn active-filters-clear" onClick={props.onClearAll}>
        {t("library.filter.clearAll")}
      </button>
    </div>
  );
}
