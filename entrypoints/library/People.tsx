import { useMemo, useState } from "react";
import { normalizeAuthorKey } from "@/lib/author";
import { PLATFORMS, platformLabel } from "@/lib/platforms";
import { formatDuration } from "@/lib/time";
import { useAgo } from "@/lib/ui/hooks";
import { useLocale, type MessageKey } from "@/lib/i18n";
import type { CapturedProfile } from "@/lib/types";
import type { LibraryLayout } from "@/lib/library-route";
import {
  BookmarkFilledIcon,
  BookmarkIcon,
  CheckIcon,
  ExternalIcon,
  TagIcon,
  TrashIcon,
} from "@/lib/ui/icons";
import { visitCountLabel } from "./helpers";
import PersonAvatar from "./PersonAvatar";
import "./people-templates.css";

type PeopleSort = "recent" | "time" | "visits";

const NO_SELECTION = new Set<string>();

const SORTS: Array<{ value: PeopleSort; shortKey: MessageKey; labelKey: MessageKey }> = [
  { value: "recent", shortKey: "library.people.sortRecentShort", labelKey: "library.people.sortRecent" },
  { value: "visits", shortKey: "library.people.sortVisitsShort", labelKey: "library.people.sortVisits" },
  { value: "time", shortKey: "library.people.sortTimeShort", labelKey: "library.people.sortTime" },
];

/**
 * People view: author pages are records of their own. The use case is
 * "who was that photographer I looked at last week", so name, platform,
 * how often and how long matter more than any single post.
 *
 * The main column is one roster: identity and bio on the left, three shared
 * measure columns, and a fixed action column so every row stays aligned.
 */
export default function People({
  profiles,
  layout = "timeline",
  queryActive,
  postAuthors,
  onShowPosts,
  onDelete,
  selecting = false,
  selectedIds = NO_SELECTION,
  onToggleSelect,
  onToggleSaved,
  onEditTags,
  onClear,
}: {
  profiles: CapturedProfile[];
  layout?: LibraryLayout;
  queryActive: boolean;
  /** Author keys of captured posts; "Show posts" only makes sense for these. */
  postAuthors: Set<string>;
  onShowPosts: (profile: CapturedProfile) => void;
  /** Omit to render the list read-only (e.g. previews). */
  onDelete?: (profile: CapturedProfile) => void;
  /** Selection mode uses the same row-cover/check pattern as the post lists. */
  selecting?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (profile: CapturedProfile) => void;
  onToggleSaved?: (profile: CapturedProfile) => void;
  onEditTags?: (profile: CapturedProfile) => void;
  onClear: () => void;
}) {
  const ago = useAgo();
  const { t } = useLocale();
  const [sort, setSort] = useState<PeopleSort>("recent");

  const sorted = useMemo(() => {
    const rows = [...profiles];
    rows.sort((a, b) => {
      if (sort === "time") return b.viewMs - a.viewMs || b.lastSeenAt - a.lastSeenAt;
      if (sort === "visits") return b.visits - a.visits || b.lastSeenAt - a.lastSeenAt;
      return b.lastSeenAt - a.lastSeenAt;
    });
    return rows;
  }, [profiles, sort]);

  return (
    <div className="people" data-layout={layout}>
      <header className="people-head">
        <div>
          <h2 className="people-title">{t("library.nav.people")}</h2>
          {profiles.length > 0 ? (
            <p className="people-sub">
              {profiles.length === 1
                ? t("library.people.visitingOne")
                : t("library.people.visitingMany", { count: profiles.length })}
            </p>
          ) : null}
        </div>
        {profiles.length > 0 ? (
        <div className="people-bar">
          <div className="ui-segmented people-seg" role="group" aria-label={t("library.people.sortAria")}>
            {SORTS.map((option) => {
              const active = sort === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  className="ui-segment people-seg-btn"
                  aria-pressed={active}
                  aria-label={`${t(option.shortKey)} · ${t(option.labelKey)}`}
                  title={t(option.labelKey)}
                  onClick={() => setSort(option.value)}
                >
                  {t(option.shortKey)}
                </button>
              );
            })}
          </div>
        </div>
        ) : null}
      </header>

      {profiles.length === 0 ? (
        <div className="people-empty">
          <p className="people-empty-line">
            <span>{queryActive ? t("library.people.noMatch") : t("library.people.emptyTitle")}</span>
            {queryActive ? (
              <button type="button" className="link-btn people-empty-clear" onClick={onClear}>
                {t("library.search.clear")}
              </button>
            ) : null}
          </p>
          {queryActive ? null : <p className="people-empty-hint">{t("library.people.emptyBody")}</p>}
        </div>
      ) : (
        <div className="people-directory">
          <div className="people-columns" aria-hidden="true">
            <span>{t("library.nav.people")}</span>
            <span className="people-column-stats">
              <span>{t("library.people.colVisits")}</span>
              <span>{t("library.people.colTime")}</span>
              <span>{t("library.people.colSeen")}</span>
            </span>
            <span />
          </div>
          <div className="people-list">
            {sorted.map((profile) => {
              const meta = PLATFORMS[profile.platform];
              const hasPosts = postAuthors.has(
                normalizeAuthorKey({ name: profile.name, handle: profile.handle }),
              );
              const isSelected = selectedIds.has(profile.id);
              const selectionMode = selecting && onToggleSelect !== undefined;
              const tags = profile.tags ?? [];
              return (
                <article
                  className={`person-row${selectionMode ? " is-selecting" : ""}${isSelected ? " is-selected" : ""}`}
                  key={profile.id}
                >
                  {selectionMode ? (
                    <>
                      <button
                        type="button"
                        className="row-cover person-cover"
                        aria-pressed={isSelected}
                        aria-label={t("library.people.selectAria", { name: profile.name })}
                        onClick={() => onToggleSelect?.(profile)}
                      />
                      <span className={`row-check person-check${isSelected ? " is-on" : ""}`} aria-hidden="true">
                        <CheckIcon />
                      </span>
                    </>
                  ) : null}
                  <div className="person-id">
                    <a
                      className="person-link"
                      href={profile.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t("library.people.openProfileAria", { name: profile.name })}
                      title={hasPosts ? undefined : t("library.people.noPostsTitle")}
                    >
                      <span className="person-avatar">
                        <PersonAvatar name={profile.name} avatar={profile.avatar} />
                      </span>
                      <span className="person-name">{profile.name}</span>
                    </a>
                    <p className="person-meta">
                      {profile.handle && profile.handle !== profile.name ? (
                        <>
                          <span className="person-handle">@{profile.handle}</span>
                          <span className="person-sep" aria-hidden="true">·</span>
                        </>
                      ) : null}
                      <span className="person-platform">
                        <span
                          className="person-platform-dot"
                          style={{ background: meta?.tint ?? "var(--ink-3)" }}
                          aria-hidden="true"
                        />
                        {platformLabel(profile.platform)}
                      </span>
                      {profile.followersLabel ? (
                        <>
                          <span className="person-sep" aria-hidden="true">·</span>
                          <span className="person-followers">{profile.followersLabel}</span>
                        </>
                      ) : null}
                    </p>
                    {profile.bio ? <p className="person-bio">{profile.bio}</p> : null}
                    {profile.saved || tags.length > 0 ? (
                      <div className="person-labels">
                        {profile.saved ? (
                          <span className="person-saved-flag">
                            <BookmarkFilledIcon aria-hidden="true" />
                            {t("library.people.savedBadge")}
                          </span>
                        ) : null}
                        {tags.map((tag) => (
                          <span className="person-tag-chip" key={tag}>
                            #{tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <dl className="person-stats">
                    <div className="person-stat">
                      <dt>{t("library.people.colVisits")}</dt>
                      <dd>{visitCountLabel(profile.visits)}</dd>
                    </div>
                    <div className="person-stat">
                      <dt>{t("library.people.colTime")}</dt>
                      <dd title={t("library.people.viewTitle")}>{formatDuration(profile.viewMs)}</dd>
                    </div>
                    <div className="person-stat">
                      <dt>{t("library.people.colSeen")}</dt>
                      <dd>{ago(profile.lastSeenAt)}</dd>
                    </div>
                  </dl>

                  <div className="person-actions">
                    {hasPosts ? (
                      <button type="button" className="btn btn-sm person-posts" onClick={() => onShowPosts(profile)}>
                        {t("library.people.showPosts")}
                      </button>
                    ) : null}
                    <div className="person-action-icons">
                      {onToggleSaved ? (
                        <button
                          type="button"
                          className={`icon-btn person-save${profile.saved ? " is-active" : ""}`}
                          aria-pressed={profile.saved}
                          aria-label={t(
                            profile.saved ? "library.people.unsaveAria" : "library.people.saveAria",
                            { name: profile.name },
                          )}
                          title={t(
                            profile.saved ? "library.people.unsaveAria" : "library.people.saveAria",
                            { name: profile.name },
                          )}
                          onClick={() => onToggleSaved(profile)}
                        >
                          {profile.saved ? (
                            <BookmarkFilledIcon aria-hidden="true" />
                          ) : (
                            <BookmarkIcon aria-hidden="true" />
                          )}
                        </button>
                      ) : null}
                      {onEditTags ? (
                        <button
                          type="button"
                          className="icon-btn person-tag"
                          aria-label={t("library.people.editTagsAria", { name: profile.name })}
                          title={t("library.people.editTags")}
                          onClick={() => onEditTags(profile)}
                        >
                          <TagIcon aria-hidden="true" />
                        </button>
                      ) : null}
                      {onDelete ? (
                        <button
                          type="button"
                          className="icon-btn person-delete"
                          onClick={() => onDelete(profile)}
                          aria-label={t("library.people.deleteAria", { name: profile.name })}
                          title={t("library.people.delete")}
                        >
                          <TrashIcon aria-hidden="true" />
                        </button>
                      ) : null}
                      <a
                        className="icon-btn person-open"
                        href={profile.url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={t("library.people.openProfileNewTab", { name: profile.name })}
                        title={t("library.people.openProfileTitle")}
                      >
                        <ExternalIcon aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
