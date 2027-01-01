import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AdFilter, Facets, ForumFilter, MediaFilter } from "@/lib/search";
import { useLocale, type MessageKey } from "@/lib/i18n";
import type { CapturedProfile, Platform, PostKind, SavedSearch } from "@/lib/types";
import { PLATFORMS, platformLabel } from "@/lib/platforms";
import { authorInitials } from "@/lib/author";
import { safeImageSrc } from "@/lib/url";
import { formatCount } from "@/lib/time";
import { CloseIcon, SlidersIcon } from "@/lib/ui/icons";
import { postCountLabel } from "./helpers";
import { SidebarSavedSearches } from "./SavedSearches";

export const MEDIA_OPTIONS: Array<{ value: MediaFilter; labelKey: MessageKey }> = [
  { value: "any", labelKey: "library.filter.mediaAny" },
  { value: "image", labelKey: "library.filter.mediaImage" },
  { value: "video", labelKey: "library.filter.mediaVideo" },
  { value: "none", labelKey: "library.filter.mediaNone" },
];

export const AD_OPTIONS: Array<{ value: AdFilter; labelKey: MessageKey }> = [
  { value: "any", labelKey: "library.filter.adAny" },
  { value: "exclude", labelKey: "library.filter.adHide" },
  { value: "only", labelKey: "library.filter.adOnly" },
];

export const FORUM_OPTIONS: Array<{ value: ForumFilter; labelKey: MessageKey }> = [
  { value: "any", labelKey: "library.filter.forumAny" },
  { value: "only", labelKey: "library.filter.forumGroups" },
  { value: "exclude", labelKey: "library.filter.forumMain" },
];

export const KIND_OPTIONS: Array<{ value: PostKind | "all"; labelKey: MessageKey }> = [
  { value: "all", labelKey: "library.filter.kindAny" },
  { value: "post", labelKey: "library.filter.kindPosts" },
  { value: "article", labelKey: "library.filter.kindArticles" },
  { value: "reel", labelKey: "library.filter.kindReels" },
  { value: "video", labelKey: "library.filter.kindVideo" },
  { value: "photo", labelKey: "library.filter.kindPhotos" },
  { value: "story", labelKey: "library.kind.story" },
  { value: "thread", labelKey: "library.filter.kindThreads" },
  { value: "note", labelKey: "library.filter.kindNotes" },
  { value: "unknown", labelKey: "library.kind.unknown" },
];

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * Keep the native date input uncontrolled so a render-driven value write cannot
 * interrupt a year that is still being typed. Mirror external changes (preset
 * day, clear, saved search) through the ref effect instead.
 */
function FilterDateField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: string;
  min?: string;
  max?: string;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (inputRef.current && inputRef.current.value !== value) inputRef.current.value = value;
  }, [value]);
  return (
    <label className="fp-date-field">
      <span>{label}</span>
      <input
        ref={inputRef}
        type="date"
        defaultValue={value}
        min={min || undefined}
        max={max || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** Small avatar used by the author filters; falls back to initials on error. */
export function FilterAuthorAvatar({ name, avatar }: { name: string; avatar?: string }) {
  const [broken, setBroken] = useState(false);
  const src = !broken ? safeImageSrc(avatar) : null;
  if (src) {
    return (
      <img
        className="side-author-avatar"
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="side-author-avatar side-author-avatar--initial" aria-hidden="true">
      {authorInitials(name)}
    </span>
  );
}

export default function FilterPanel({
  open,
  onClose,
  facets,
  peopleMode = false,
  peopleProfiles = [],
  platformFilter,
  onTogglePlatform,
  authorFilter,
  onToggleAuthor,
  tag,
  onTag,
  quotedOnly,
  onQuotedOnly,
  taggedOnly,
  onTaggedOnly,
  savedOnly,
  onSavedOnly,
  ad,
  onAd,
  forum,
  onForum,
  kind,
  onKind,
  media,
  onMedia,
  dateFrom,
  dateTo,
  onDateRange,
  since,
  onClearSince,
  selectedDay,
  onSelectDay,
  onReset,
  activeFilters,
  savedSearches = [],
  activeSavedSearchId = null,
  savedSearchModified = false,
  canSaveSearch = false,
  onApplySavedSearch,
  onRenameSavedSearch,
  onDeleteSavedSearch,
  onSaveCurrentSearch,
  resultCount,
}: {
  open: boolean;
  onClose: () => void;
  facets: Facets;
  peopleMode?: boolean;
  peopleProfiles?: CapturedProfile[];
  platformFilter: Platform[];
  onTogglePlatform: (platform: Platform) => void;
  authorFilter: string[];
  onToggleAuthor: (key: string) => void;
  tag: string | null;
  onTag: (tag: string | null) => void;
  quotedOnly: boolean;
  onQuotedOnly: (value: boolean) => void;
  taggedOnly: boolean;
  onTaggedOnly: (value: boolean) => void;
  savedOnly: boolean;
  onSavedOnly: (value: boolean) => void;
  ad: AdFilter;
  onAd: (value: AdFilter) => void;
  forum: ForumFilter;
  onForum: (value: ForumFilter) => void;
  kind: PostKind | "all";
  onKind: (value: PostKind | "all") => void;
  media: MediaFilter;
  onMedia: (value: MediaFilter) => void;
  /** Local YYYY-MM-DD bounds; either side may be empty. */
  dateFrom: string;
  dateTo: string;
  onDateRange: (from: string, to: string) => void;
  /** The "since your last visit" window, when opened from the resume capsule. */
  since: number | null;
  onClearSince: () => void;
  selectedDay: string | null;
  onSelectDay: (day: string | null) => void;
  onReset: () => void;
  activeFilters: number;
  savedSearches?: SavedSearch[];
  activeSavedSearchId?: string | null;
  savedSearchModified?: boolean;
  canSaveSearch?: boolean;
  onApplySavedSearch?: (search: SavedSearch) => void;
  onRenameSavedSearch?: (search: SavedSearch) => void;
  onDeleteSavedSearch?: (search: SavedSearch) => void;
  onSaveCurrentSearch?: () => void;
  resultCount: number;
}) {
  const { t } = useLocale();
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const [showAllAuthors, setShowAllAuthors] = useState(false);
  const [authorSearch, setAuthorSearch] = useState("");
  const [showAllTags, setShowAllTags] = useState(false);
  const [tagSearch, setTagSearch] = useState("");

  const platformFacets = useMemo(() => {
    if (!peopleMode) return facets.platforms;
    const counts = new Map<Platform, number>();
    for (const profile of peopleProfiles) counts.set(profile.platform, (counts.get(profile.platform) ?? 0) + 1);
    return [...counts.entries()]
      .map(([platform, count]) => ({ platform, count }))
      .sort((a, b) => b.count - a.count);
  }, [peopleMode, peopleProfiles, facets.platforms]);

  const topAuthors = facets.authors.slice(0, 10);
  const extraActiveAuthors = facets.authors.filter(
    (author) => authorFilter.includes(author.key) && !topAuthors.some((entry) => entry.key === author.key),
  );
  const authorNeedle = authorSearch.trim().toLowerCase();
  const authors = showAllAuthors
    ? facets.authors.filter((author) =>
        authorNeedle ? `${author.name} ${author.handle ?? ""}`.toLowerCase().includes(authorNeedle) : true,
      )
    : [...extraActiveAuthors, ...topAuthors];
  const topTags = facets.tags.slice(0, 14);
  const activeTag = tag ? facets.tags.find((entry) => entry.tag === tag) : undefined;
  const listedTags = showAllTags
    ? facets.tags
    : activeTag && !topTags.some((entry) => entry.tag === activeTag.tag)
      ? [activeTag, ...topTags]
      : topTags;
  const tagNeedle = tagSearch.trim().toLowerCase();
  const tags = tagNeedle
    ? facets.tags.filter((entry) => entry.tag.toLowerCase().includes(tagNeedle))
    : listedTags;

  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const anyTime = selectedDay === null && !dateFrom && !dateTo && since === null;
  const clearTime = () => {
    onSelectDay(null);
    onDateRange("", "");
    onClearSince();
  };

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey, true);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [open]);

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const root = panelRef.current;
    if (!root) return;
    const items = [...root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), select, input, textarea, [tabindex]:not([tabindex="-1"])')].filter(
      (el) => el.offsetParent !== null,
    );
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !root.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  return (
    <div className="filter-layer">
      <button
        type="button"
        className="filter-scrim"
        aria-label={t("library.filters.close")}
        tabIndex={-1}
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        className="filter-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onPanelKeyDown}
      >
        <header className="filter-panel-head">
          <h2 id={titleId} className="filter-panel-title">
            <SlidersIcon aria-hidden="true" /> {t("library.filters.title")}
            {activeFilters > 0 ? <span className="filter-count">{activeFilters}</span> : null}
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={t("library.filters.close")}
            title={t("library.filters.close")}
          >
            <CloseIcon />
          </button>
        </header>

        <div className="filter-panel-body">
          <section className="fp-section">
            <h3 className="fp-title">{t("library.section.platforms")}</h3>
            <div className="fp-chips">
              {platformFacets.length === 0 ? (
                <p className="side-empty">{t("library.empty.noCaptures")}</p>
              ) : null}
              {platformFacets.map(({ platform, count }) => {
                const active = platformFilter.includes(platform);
                return (
                  <button
                    key={platform}
                    type="button"
                    className={`chip fp-chip${active ? " is-active" : ""}`}
                    onClick={() => onTogglePlatform(platform)}
                    aria-pressed={active}
                  >
                    <span className="platform-dot" style={{ background: PLATFORMS[platform].tint }} />
                    <span>{platformLabel(platform)}</span>
                    <span className="fp-count">{formatCount(count)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {!peopleMode && authors.length > 0 ? (
            <section className="fp-section">
              <h3 className="fp-title">{t("library.section.authors")}</h3>
              {showAllAuthors ? (
                <input
                  type="search"
                  className="fp-input"
                  value={authorSearch}
                  onChange={(event) => setAuthorSearch(event.target.value)}
                  placeholder={t("library.filter.authorSearch")}
                  aria-label={t("library.filter.authorSearch")}
                />
              ) : null}
              <div className="fp-authors">
                {authors.map((author) => {
                  const active = authorFilter.includes(author.key);
                  return (
                    <button
                      key={author.key}
                      type="button"
                      className={`side-author${active ? " is-active" : ""}`}
                      onClick={() => onToggleAuthor(author.key)}
                      aria-pressed={active}
                      title={`${author.name} · ${postCountLabel(author.count)}`}
                    >
                      <FilterAuthorAvatar name={author.name} avatar={author.avatar} />
                      <span className="side-author-name">{author.name}</span>
                      <span className="fp-count">{author.count}</span>
                    </button>
                  );
                })}
              </div>
              {showAllAuthors && authors.length === 0 ? (
                <p className="side-empty">{t("library.filter.noAuthors")}</p>
              ) : null}
              {facets.authors.length > 10 ? (
                <button
                  type="button"
                  className="link-btn fp-more"
                  onClick={() => {
                    setShowAllAuthors((current) => !current);
                    setAuthorSearch("");
                  }}
                >
                  {showAllAuthors ? t("library.filter.less") : t("library.filter.moreAuthors")}
                  <span className="fp-count">{facets.authors.length}</span>
                </button>
              ) : null}
            </section>
          ) : null}

          {!peopleMode ? (
            <>
              <section className="fp-section">
                <h3 className="fp-title">{t("library.filters.time")}</h3>
                <div className="fp-chips">
                  <button
                    type="button"
                    className={`chip${anyTime ? " is-active" : ""}`}
                    onClick={clearTime}
                    aria-pressed={anyTime}
                  >
                    {t("library.filters.anyTime")}
                  </button>
                  <button
                    type="button"
                    className={`chip${selectedDay === localDayKey(today) ? " is-active" : ""}`}
                    onClick={() => onSelectDay(selectedDay === localDayKey(today) ? null : localDayKey(today))}
                    aria-pressed={selectedDay === localDayKey(today)}
                  >
                    {t("library.day.today")}
                  </button>
                  <button
                    type="button"
                    className={`chip${selectedDay === localDayKey(yesterday) ? " is-active" : ""}`}
                    onClick={() => onSelectDay(selectedDay === localDayKey(yesterday) ? null : localDayKey(yesterday))}
                    aria-pressed={selectedDay === localDayKey(yesterday)}
                  >
                    {t("library.day.yesterday")}
                  </button>
                  {selectedDay && selectedDay !== localDayKey(today) && selectedDay !== localDayKey(yesterday) ? (
                    <button
                      type="button"
                      className="chip chip--removable is-active"
                      onClick={() => onSelectDay(null)}
                      title={t("library.filter.clearDay")}
                    >
                      {selectedDay} <span aria-hidden="true">×</span>
                    </button>
                  ) : null}
                  {since !== null ? (
                    <button
                      type="button"
                      className="chip chip--removable is-active"
                      onClick={onClearSince}
                      title={t("library.filter.clearSince")}
                    >
                      {t("library.filter.sinceLastVisit")} <span aria-hidden="true">×</span>
                    </button>
                  ) : null}
                </div>
                <div className="fp-daterange">
                  <FilterDateField
                    label={t("library.filter.from")}
                    value={dateFrom}
                    max={dateTo}
                    onChange={(value) => onDateRange(value, dateTo)}
                  />
                  <span className="fp-date-sep" aria-hidden="true">
                    –
                  </span>
                  <FilterDateField
                    label={t("library.filter.to")}
                    value={dateTo}
                    min={dateFrom}
                    onChange={(value) => onDateRange(dateFrom, value)}
                  />
                  {dateFrom || dateTo ? (
                    <button
                      type="button"
                      className="chip chip--removable is-active"
                      onClick={() => onDateRange("", "")}
                      title={t("library.filter.clearRange")}
                    >
                      {t("library.filter.clearRange")} <span aria-hidden="true">×</span>
                    </button>
                  ) : null}
                </div>
              </section>

              <section className="fp-section">
                <h3 className="fp-title">{t("library.filters.content")}</h3>
                <div className="fp-group">
                  <span className="fp-label">{t("library.filters.mediaLabel")}</span>
                  <div className="fp-chips">
                    {MEDIA_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={`chip${media === option.value ? " is-active" : ""}`}
                        onClick={() => onMedia(option.value)}
                        aria-pressed={media === option.value}
                      >
                        {t(option.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="fp-group">
                  <span className="fp-label">{t("library.filters.formatLabel")}</span>
                  <div className="fp-chips">
                    {KIND_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={`chip${kind === option.value ? " is-active" : ""}`}
                        onClick={() => onKind(option.value)}
                        aria-pressed={kind === option.value}
                      >
                        {t(option.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="fp-group">
                  <span className="fp-label">{t("library.filters.adLabel")}</span>
                  <div className="fp-chips">
                    {AD_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={`chip${ad === option.value ? " is-active" : ""}`}
                        onClick={() => onAd(option.value)}
                        aria-pressed={ad === option.value}
                      >
                        {t(option.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="fp-group">
                  <span className="fp-label">{t("library.filters.forumLabel")}</span>
                  <div className="fp-chips">
                    {FORUM_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={`chip${forum === option.value ? " is-active" : ""}`}
                        onClick={() => onForum(option.value)}
                        aria-pressed={forum === option.value}
                      >
                        {t(option.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="fp-group">
                  <span className="fp-label">{t("library.filter.statusLabel")}</span>
                  <div className="fp-chips">
                    <button
                      type="button"
                      className={`chip${quotedOnly ? " is-active" : ""}`}
                      onClick={() => onQuotedOnly(!quotedOnly)}
                      aria-pressed={quotedOnly}
                    >
                      {t("library.filter.quoted")}
                    </button>
                    <button
                      type="button"
                      className={`chip${taggedOnly ? " is-active" : ""}`}
                      onClick={() => onTaggedOnly(!taggedOnly)}
                      aria-pressed={taggedOnly}
                    >
                      {t("library.filter.tagged")}
                    </button>
                  </div>
                </div>
                <div className="fp-group">
                  <span className="fp-label">{t("library.section.tags")}</span>
                  {facets.tags.length > 0 ? (
                    <input
                      type="search"
                      className="fp-input fp-tag-search"
                      value={tagSearch}
                      onChange={(event) => setTagSearch(event.target.value)}
                      placeholder={t("library.filter.tagSearch")}
                      aria-label={t("library.filter.tagSearch")}
                    />
                  ) : null}
                  <div className="fp-chips">
                    <button
                      type="button"
                      className={`chip${savedOnly ? " is-active" : ""}`}
                      onClick={() => onSavedOnly(!savedOnly)}
                      aria-pressed={savedOnly}
                    >
                      {t("library.badge.saved")}
                    </button>
                    {tags.map(({ tag: name, count }) => (
                      <button
                        key={name}
                        type="button"
                        className={`chip fp-tag${tag === name ? " is-active" : ""}`}
                        onClick={() => onTag(tag === name ? null : name)}
                        aria-pressed={tag === name}
                      >
                        #{name}
                        <span className="fp-count">{count}</span>
                      </button>
                    ))}
                  </div>
                  {tagNeedle && tags.length === 0 ? (
                    <p className="side-empty">{t("library.filter.noTags")}</p>
                  ) : null}
                  {!tagNeedle && facets.tags.length > 14 ? (
                    <button
                      type="button"
                      className="link-btn fp-more"
                      onClick={() => setShowAllTags((current) => !current)}
                    >
                      {showAllTags ? t("library.filter.less") : t("library.filter.moreTags")}
                      <span className="fp-count">{facets.tags.length}</span>
                    </button>
                  ) : null}
                </div>
              </section>

              {onApplySavedSearch && onRenameSavedSearch && onDeleteSavedSearch && onSaveCurrentSearch ? (
                <section className="fp-section fp-section--saved">
                  <SidebarSavedSearches
                    searches={savedSearches}
                    activeId={activeSavedSearchId}
                    modified={savedSearchModified}
                    canCreate={canSaveSearch}
                    onApply={(search) => onApplySavedSearch(search)}
                    onRename={(search) => onRenameSavedSearch(search)}
                    onDelete={(search) => onDeleteSavedSearch(search)}
                    onCreate={() => {
                      if (canSaveSearch) onSaveCurrentSearch();
                    }}
                  />
                </section>
              ) : null}
            </>
          ) : null}
        </div>

        <footer className="filter-panel-foot">
          <button type="button" className="btn btn-ghost" onClick={onReset} disabled={activeFilters === 0}>
            {t("library.common.clearEverything")}
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {peopleMode
              ? t(resultCount === 1 ? "library.filter.showPeopleOne" : "library.filter.showPeople", {
                  count: formatCount(resultCount),
                })
              : t(resultCount === 1 ? "library.filter.showPostsOne" : "library.filter.showPosts", {
                  count: formatCount(resultCount),
                })}
          </button>
        </footer>
      </aside>
    </div>
  );
}
