import type { CSSProperties } from "react";
import { useLocale } from "@/lib/i18n";
import { browser } from "wxt/browser";
import { formatCount } from "@/lib/time";
import type { Collection, DayCount, Platform } from "@/lib/types";
import { PLATFORMS, platformLabel, readableInk } from "@/lib/platforms";
import { ExpandedIcon, SettingsIcon, DigestIcon, BookmarkIcon, UsersIcon } from "@/lib/ui/icons";
import BrandMark from "@/lib/ui/BrandMark";
import ActivityRail from "./ActivityRail";
import { SidebarCollections } from "./Collections";

export default function Sidebar({
  postCount,
  buckets,
  selectedDay,
  onSelectDay,
  onReset,
  savedOnly = false,
  savedCount = 0,
  onSavedOnly,
  profilesActive = false,
  profileCount = 0,
  onPeople,
  collections = [],
  collectionCounts,
  activeCollectionId = null,
  onOpenCollection,
  onRenameCollection,
  onDeleteCollection,
  onCreateCollection,
  route = "library",
  onDigest,
  hasFilters = false,
  platformFacets = [],
  platformFilter = [],
  onTogglePlatform,
  onSelectAllPlatforms,
  onClearPlatforms,
}: {
  postCount: number;
  buckets: DayCount[];
  selectedDay: string | null;
  onSelectDay: (day: string | null) => void;
  onReset: () => void;
  /** The Bookmarked view is the same archive narrowed to user-saved posts. */
  savedOnly?: boolean;
  savedCount?: number;
  onSavedOnly?: (value: boolean) => void;
  /** Author pages are kept as their own records, listed in the People view. */
  profilesActive?: boolean;
  profileCount?: number;
  onPeople?: () => void;
  /** Sidebar collections section. */
  collections?: Collection[];
  collectionCounts?: Map<string, number>;
  activeCollectionId?: string | null;
  onOpenCollection?: (collection: Collection) => void;
  onRenameCollection?: (collection: Collection) => void;
  onDeleteCollection?: (collection: Collection) => void;
  onCreateCollection?: () => void;
  /** Digest renders inside the library shell. */
  route?: "library" | "digest";
  onDigest?: () => void;
  /** True when a query, filter or day is active: the timeline is a filtered view. */
  hasFilters?: boolean;
  /** One-click platform filter, shown right under the calendar. */
  platformFacets?: { platform: Platform; count: number }[];
  platformFilter?: Platform[];
  onTogglePlatform?: (platform: Platform) => void;
  onSelectAllPlatforms?: () => void;
  onClearPlatforms?: () => void;
}) {
  const { t } = useLocale();

  return (
    <aside className="sidebar">
      <div className="brand">
        <BrandMark className="mark" />
        <div>
          <div className="wordmark">Aftersee</div>
          <small>{t("welcome.brandTagline")}</small>
        </div>
      </div>

      <nav className="nav" aria-label={t("library.navAria")}>
        <button
          className={`nav-item${route === "library" && !hasFilters && !savedOnly && !profilesActive ? " is-active" : ""}`}
          onClick={onReset}
        >
          <ExpandedIcon />
          <span>{t("library.nav.allPosts")}</span>
          <span className="nav-count">{formatCount(postCount)}</span>
        </button>

        {onSavedOnly ? (
          <button
            className={`nav-item${route === "library" && savedOnly && !profilesActive ? " is-active" : ""}`}
            onClick={() => onSavedOnly(!savedOnly)}
            aria-pressed={route === "library" && savedOnly && !profilesActive}
            title={t("library.nav.saved")}
          >
            <BookmarkIcon />
            <span>{t("library.nav.saved")}</span>
            <span className="nav-count">{formatCount(savedCount)}</span>
          </button>
        ) : null}

        {onPeople ? (
          <button
            className={`nav-item${route === "library" && profilesActive ? " is-active" : ""}`}
            onClick={onPeople}
            aria-pressed={route === "library" && profilesActive}
            title={t("library.nav.people")}
          >
            <UsersIcon />
            <span>{t("library.nav.people")}</span>
            <span className="nav-count">{formatCount(profileCount)}</span>
          </button>
        ) : null}

        {onDigest ? (
          <button
            className={`nav-item${route === "digest" ? " is-active" : ""}`}
            onClick={onDigest}
            aria-pressed={route === "digest"}
            title={t("library.nav.digestTitle")}
          >
            <DigestIcon />
            <span>{t("library.nav.digest")}</span>
          </button>
        ) : null}

      </nav>

      <ActivityRail buckets={buckets} selectedDay={selectedDay} onSelectDay={onSelectDay} />

      {onTogglePlatform ? (
        <div className="side-section side-platforms-section">
          <div className="side-platforms-head">
            <div className="side-section-title">{t("library.section.platforms")}</div>
            {platformFacets.length > 0 ? (
              <div className="side-platforms-actions">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => onSelectAllPlatforms?.()}
                  disabled={platformFacets.every(({ platform }) => platformFilter.includes(platform))}
                >
                  {t("library.platforms.selectAll")}
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => onClearPlatforms?.()}
                  disabled={platformFilter.length === 0}
                >
                  {t("library.common.clear")}
                </button>
              </div>
            ) : null}
          </div>
          {platformFacets.length === 0 ? (
            <p className="side-empty">
              {t("library.empty.noCaptures")}
            </p>
          ) : (
            <div className="side-platforms" role="group" aria-label={t("library.section.platforms")}>
              {platformFacets.map(({ platform, count }) => {
                const active = platformFilter.includes(platform);
                const label = platformLabel(platform);
                const tint = PLATFORMS[platform].tint;
                return (
                  <button
                    key={platform}
                    type="button"
                    className={`side-platform${active ? " is-active" : ""}`}
                    onClick={() => onTogglePlatform(platform)}
                    aria-pressed={active}
                    title={`${label} · ${formatCount(count)}`}
                    style={{ "--platform-tint": tint, "--platform-ink": readableInk(tint) } as CSSProperties}
                  >
                    <span className="side-platform-name">{label}</span>
                    <span className="side-platform-count">{formatCount(count)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {onCreateCollection ? (
        <SidebarCollections
          collections={collections}
          counts={collectionCounts ?? new Map()}
          activeCollectionId={activeCollectionId}
          onOpen={(collection) => onOpenCollection?.(collection)}
          onRename={(collection) => onRenameCollection?.(collection)}
          onDelete={(collection) => onDeleteCollection?.(collection)}
          onCreate={onCreateCollection}
        />
      ) : null}

      <div className="side-footer">
        <a className="nav-item" href={browser.runtime.getURL("/options.html")} target="_blank" rel="noreferrer">
          <SettingsIcon />
          <span>{t("library.settings")}</span>
        </a>
      </div>
    </aside>
  );
}
