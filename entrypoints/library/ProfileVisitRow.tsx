import { normalizeAuthorKey } from "@/lib/author";
import { PLATFORMS, platformLabel } from "@/lib/platforms";
import { formatDateTime, formatDuration } from "@/lib/time";
import { useLocale } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-core";
import { useAgo } from "@/lib/ui/hooks";
import { ExternalIcon, UsersIcon } from "@/lib/ui/icons";
import type { CapturedProfile } from "@/lib/types";
import PersonAvatar from "./PersonAvatar";
import { visitCountLabel } from "./helpers";

function timeOfDay(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(getLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/**
 * An author page visited in the feed stream. It shares the time rail with
 * posts, but is a lighter single entry: no save, selection, tags or media.
 * The visit stays readable in the stream; its actions open posts or the page.
 */
export default function ProfileVisitRow({
  profile,
  postAuthors,
  onShowPosts,
}: {
  profile: CapturedProfile;
  postAuthors: Set<string>;
  onShowPosts: (profile: CapturedProfile) => void;
}) {
  const { t } = useLocale();
  const ago = useAgo();
  const meta = PLATFORMS[profile.platform];
  const handle = profile.handle.replace(/^@+/, "");
  const hasPosts = postAuthors.has(
    normalizeAuthorKey({ name: profile.name, handle: profile.handle }),
  );

  return (
    <article className="post-row visit-row" data-visit-id={profile.id}>
      <div className="row-timecol">
        <span className="row-time" title={formatDateTime(profile.lastSeenAt)}>
          {timeOfDay(profile.lastSeenAt)}
        </span>
        <span className="row-ago-inline">{ago(profile.lastSeenAt)}</span>
      </div>
      <div className="row-body visit-body">
        <div className="visit-meta">
          <span className="visit-kind">
            <UsersIcon aria-hidden="true" />
            {t("library.timeline.visitKind")}
          </span>
          <span className="visit-sep" aria-hidden="true">
            ·
          </span>
          <span className="visit-platform">
            <span
              className="visit-platform-dot"
              style={{ background: meta?.tint ?? "var(--ink-3)" }}
              aria-hidden="true"
            />
            {platformLabel(profile.platform)}
          </span>
          {profile.followersLabel ? (
            <>
              <span className="visit-sep" aria-hidden="true">
                ·
              </span>
              <span className="visit-followers">{profile.followersLabel}</span>
            </>
          ) : null}
        </div>

        <div className="visit-identity">
          <span className="visit-avatar">
            <PersonAvatar name={profile.name} avatar={profile.avatar} />
          </span>
          <span className="visit-name">{profile.name}</span>
          {handle && handle.toLowerCase() !== profile.name.toLowerCase() ? (
            <span className="visit-handle">@{handle}</span>
          ) : null}
        </div>

        {profile.bio ? <p className="visit-bio">{profile.bio}</p> : null}

        <div className="visit-foot">
          <span className="visit-stats" title={t("library.timeline.visitTotals")}>
            {visitCountLabel(profile.visits)}
            {profile.viewMs > 0
              ? ` ${t("library.people.inView", { duration: formatDuration(profile.viewMs) })}`
              : null}
          </span>
          <span className="visit-actions">
            {hasPosts ? (
              <button type="button" className="link-btn visit-showposts" onClick={() => onShowPosts(profile)}>
                {t("library.people.showPosts")}
              </button>
            ) : null}
            <a className="link-btn visit-open" href={profile.url} target="_blank" rel="noreferrer">
              <ExternalIcon aria-hidden="true" />
              <span>{t("library.timeline.openProfile")}</span>
            </a>
          </span>
        </div>
      </div>
    </article>
  );
}
