import type { SortKey } from "@/lib/search";
import type { LibraryLayout } from "@/lib/library-route";
import { useLocale } from "@/lib/i18n";
import {
  CompactListIcon,
  ExpandedIcon,
  GalleryIcon,
  SlidersIcon,
} from "@/lib/ui/icons";
import { personCountLabel, postCountLabel } from "./helpers";
import { SavedSearchChip } from "./SavedSearches";
import { SortMenu } from "./SortMenu";

export const LAYOUT_OPTIONS = [
  {
    value: "compact",
    labelKey: "library.view.list",
    ariaKey: "library.view.listAria",
    Icon: CompactListIcon,
  },
  {
    value: "timeline",
    labelKey: "library.view.expanded",
    ariaKey: "library.view.expandedAria",
    Icon: ExpandedIcon,
  },
  {
    value: "gallery",
    labelKey: "library.view.card",
    ariaKey: "library.view.cardAria",
    Icon: GalleryIcon,
  },
] as const;

export default function FilterBar({
  filtersOpen,
  onOpenFilters,
  sort,
  onSort,
  queryActive,
  resultCount,
  resultNoun = "posts",
  peopleMode = false,
  loading,
  layout,
  onLayoutChange,
  activeFilters,
  savedSearchName = null,
  savedSearchModified = false,
  canSaveSearch = false,
  onSaveSearch,
  onUpdateSavedSearch,
  onRenameSavedSearch,
  onClearSavedSearch,
}: {
  filtersOpen: boolean;
  onOpenFilters: () => void;
  sort: SortKey;
  onSort: (value: SortKey) => void;
  queryActive: boolean;
  resultCount: number;
  resultNoun?: "posts" | "people";
  /** People has its own sort vocabulary; only its layout switch is shared. */
  peopleMode?: boolean;
  loading: boolean;
  layout: LibraryLayout;
  onLayoutChange: (value: LibraryLayout) => void;
  activeFilters: number;
  /** Active saved search: shown as a pressed chip with rename/clear affordances. */
  savedSearchName?: string | null;
  savedSearchModified?: boolean;
  /** Show "Save search" when a query or filter is active. */
  canSaveSearch?: boolean;
  onSaveSearch?: () => void;
  onUpdateSavedSearch?: () => void;
  onRenameSavedSearch?: () => void;
  onClearSavedSearch?: () => void;
}) {
  const { t } = useLocale();

  return (
    <div className="filterbar">
      <div className="filter-controls">
        <button
          type="button"
          className={`btn btn-sm filter-open${filtersOpen ? " is-open" : ""}`}
          onClick={onOpenFilters}
          aria-label={t("library.filters.title")}
          aria-haspopup="dialog"
          aria-expanded={filtersOpen}
        >
          <SlidersIcon aria-hidden="true" />
          <span className="filter-open-label">{t("library.filters.title")}</span>
          {activeFilters > 0 ? <span className="filter-count">{activeFilters}</span> : null}
        </button>

        {!peopleMode && savedSearchName && onUpdateSavedSearch && onRenameSavedSearch && onClearSavedSearch ? (
          <SavedSearchChip
            name={savedSearchName}
            modified={savedSearchModified}
            onSave={onUpdateSavedSearch}
            onRename={onRenameSavedSearch}
            onClear={onClearSavedSearch}
          />
        ) : !peopleMode && canSaveSearch && onSaveSearch ? (
          <button type="button" className="chip" onClick={onSaveSearch} title={t("library.savedSearches.saveTooltip")}>
            {t("library.savedSearches.save")}
          </button>
        ) : null}
      </div>

      <div className="filter-right">
        <span className="result-count" role="status" aria-live="polite" aria-atomic="true">
          {loading
            ? t("library.results.opening")
            : resultNoun === "people"
              ? personCountLabel(resultCount)
              : postCountLabel(resultCount)}
        </span>

        {!peopleMode ? <SortMenu sort={sort} onSort={onSort} queryActive={queryActive} /> : null}
        <div className="layout-switch ui-segmented" role="group" aria-label={t("library.view.aria")}>
          {LAYOUT_OPTIONS.map((option) => {
            const Icon = option.Icon;
            const active = option.value === layout;
            return (
              <button
                key={option.value}
                type="button"
                className={`layout-choice${active ? " is-active" : ""}`}
                aria-pressed={active}
                aria-label={t(option.ariaKey)}
                title={t(option.ariaKey)}
                onClick={() => onLayoutChange(option.value)}
              >
                <Icon aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
