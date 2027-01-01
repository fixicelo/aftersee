import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { authorInitials } from "@/lib/author";
import { mediaForDisplay } from "@/lib/media";
import { highlightSegments, postSeenAt, quotedSnippet, snippetAround, type ParsedQuery } from "@/lib/search";
import { dayLabel, formatDateTime, formatDuration } from "@/lib/time";
import { useAgo } from "@/lib/ui/hooks";
import type { CapturedPost } from "@/lib/types";
import { useLocale } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-core";
import { PlatformChip } from "@/lib/ui/PlatformChip";
import { BookmarkFilledIcon, CheckIcon, ExternalIcon } from "@/lib/ui/icons";
import { PLATFORMS, readableInk } from "@/lib/platforms";
import { safeImageSrc } from "@/lib/url";
import { dayLabelText, kindLabel, locationTrail, mediaCountLabel, postRowAria } from "./helpers";
import { formatStatFull, formatStatValue, statEntries } from "./PostDrawer";
import { MediaUnavailable } from "./MediaFallback";
import { useSnapshotFallback } from "./useSnapshotFallback";

function timeOfDay(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function Highlighted({ text, parsed }: { text: string; parsed: ParsedQuery }) {
  const segments = highlightSegments(text, parsed);
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? <mark key={index}>{segment.text}</mark> : <span key={index}>{segment.text}</span>,
      )}
    </>
  );
}

/**
 * A powerline-style trail for "where was this seen": platform › place(s) › author.
 * The ramp runs from brand dark to page light: the platform carries the solid
 * brand tint, the places take a lighter wash of the same tint, and the author
 * closes the row on paper. Shared variables live on the trail so every place
 * block inherits the row's platform colour.
 */
function RowTrail({
  post,
  parsed,
  onAuthor,
}: {
  post: CapturedPost;
  parsed: ParsedQuery;
  onAuthor: (post: CapturedPost) => void;
}) {
  const { t } = useLocale();
  const [avatarBroken, setAvatarBroken] = useState(false);
  const avatarUrl = !avatarBroken ? safeImageSrc(post.author.avatar) : undefined;
  const trail = locationTrail(post);
  const [platform, ...places] = trail;
  const platformTint = (PLATFORMS[post.platform] ?? PLATFORMS.web).tint;
  const platformInk = readableInk(platformTint);
  const title = [...trail, post.author.name].join(" › ");
  return (
    <span
      className="row-trail"
      title={title}
      style={{ ["--platform-tint" as string]: platformTint, ["--platform-ink" as string]: platformInk }}
    >
      {platform ? (
        <span className="trail-seg trail-seg--platform">
          <span className="trail-dot" aria-hidden="true" />
          <span className="trail-text">{platform}</span>
        </span>
      ) : null}
      {places.map((place, index) => (
        <span className="trail-seg trail-seg--place" key={`${index}:${place}`}>
          <span className="trail-text">{place}</span>
        </span>
      ))}
      <button
        className="trail-seg trail-seg--author"
        onClick={(event) => {
          event.stopPropagation();
          onAuthor(post);
        }}
        title={t("library.a11y.showByAuthor", { name: post.author.name })}
      >
        {avatarUrl ? (
          <img
            className="row-avatar"
            src={avatarUrl}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setAvatarBroken(true)}
          />
        ) : (
          <span className="row-avatar row-avatar--initial" aria-hidden="true">
            {authorInitials(post.author.name)}
          </span>
        )}
        <span className="trail-text">
          <Highlighted text={post.author.name} parsed={parsed} />
        </span>
      </button>
    </span>
  );
}

function Thumb({ post, broken, onBroken }: { post: CapturedPost; broken: boolean; onBroken: () => void }) {
  const { t } = useLocale();
  const media = mediaForDisplay(post.media);
  const cover =
    media.find((item) => item.kind === "image") ??
    media.find((item) => item.kind === "poster") ??
    media.find((item) => item.kind === "video");
  const url = cover ? safeImageSrc(cover.url) : null;
  const isVideo = post.kind === "reel" || post.kind === "video" || media.some((item) => item.kind === "video");
  // The drawer falls back to the locally stored frame when the remote image
  // fails; the list thumbnail (and the Stories record, whose media URL is an
  // HTML page) needs the same fallback.
  const snapshot = useSnapshotFallback(cover?.snapshot);
  const src = snapshot.src ?? url;

  if (!cover || !src || snapshot.failed || (broken && !snapshot.src)) {
    return (
      <span className={`row-media row-media--unavailable${isVideo ? " is-video" : ""}`}>
        <MediaUnavailable compact />
        {isVideo ? <span className="row-play" aria-hidden="true" /> : null}
        {media.length > 1 ? (
          <span className="row-count" aria-label={t("library.media.itemsAria", { count: media.length })}>
            {media.length}
          </span>
        ) : null}
      </span>
    );
  }

  return (
    <span className={`row-media${isVideo ? " is-video" : ""}`}>
      <img
        src={src}
        alt={cover?.alt ?? ""}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => {
          if (cover?.snapshot && !snapshot.src) snapshot.load();
          else onBroken();
        }}
      />
      {isVideo ? <span className="row-play" aria-hidden="true" /> : null}
      {media.length > 1 ? (
        <span className="row-count" aria-label={t("library.media.itemsAria", { count: media.length })}>
          {media.length}
        </span>
      ) : null}
    </span>
  );
}

export default function PostRow({
  post,
  parsed,
  showDay = false,
  variant = "timeline",
  timeMode = "captured",
  onOpen,
  onAuthor,
  onTag,
  selecting = false,
  selected = false,
  onToggleSelect,
}: {
  post: CapturedPost;
  parsed: ParsedQuery;
  showDay?: boolean;
  /** "compact" is the single-line headline list; "timeline" is the day-grouped rows. */
  variant?: "timeline" | "compact";
  /** Which timestamp the row's date labels represent for the current ordering. */
  timeMode?: "captured" | "seen";
  onOpen: (post: CapturedPost) => void;
  onAuthor: (post: CapturedPost) => void;
  onTag: (tag: string) => void;
  selecting?: boolean;
  selected?: boolean;
  onToggleSelect?: (post: CapturedPost) => void;
}) {
  const ago = useAgo();
  const { t } = useLocale();
  const at = timeMode === "seen" ? postSeenAt(post) : post.capturedAt;
  const [broken, setBroken] = useState(false);
  const hasText = post.text.trim().length > 0;
  const media = mediaForDisplay(post.media);
  const hasThumb = media.some((item) => item.kind === "image" || item.kind === "poster" || item.kind === "video");
  const snippet = hasText ? quotedSnippet(post, parsed) ?? snippetAround(post.text, parsed, 260) : "";
  const kindBadge = post.kind !== "post" && post.kind !== "unknown" ? kindLabel(post.kind) : null;
  const source = post.context.sourceName;
  const stats = statEntries(post);
  const activate = () => {
    if (selecting) onToggleSelect?.(post);
    else onOpen(post);
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    // Child links and buttons keep their own keyboard behaviour.
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    }
  };

  const badges = (
    <span className="row-badges">
      {post.replyToId ? (
        <span
          className="badge badge-reply"
          title={
            post.replyTo && post.replyTo.length > 0
              ? t("library.reply.badgeTo", { handle: post.replyTo[0]! })
              : t("library.reply.badge")
          }
        >
          {t("library.reply.badge")}
        </span>
      ) : null}
      {post.isAd ? (
        <span className="badge badge-ad" title={post.adSignals.join(", ") || t("library.badge.adMarked")}>
          {t("library.badge.ad")}
        </span>
      ) : null}
      {post.isForum ? (
        <span
          className="badge badge-forum"
          title={source ? t("library.badge.seenIn", { source }) : t("library.badge.groupOrForum")}
        >
          {post.platform === "reddit" ? t("library.badge.forum") : t("library.badge.group")}
        </span>
      ) : null}
      {kindBadge ? <span className="badge">{kindBadge}</span> : null}
      {post.quoted ? (
        <span
          className="quote-pill quote-pill--row"
          role="img"
          aria-label={t("library.quote.aria")}
          title={t("library.quote.title")}
        >
          “
        </span>
      ) : null}
      {post.saved ? (
        <span className="badge badge-saved" role="img" aria-label={t("library.badge.saved")}>
          <BookmarkFilledIcon />
        </span>
      ) : null}
    </span>
  );

  if (variant === "compact") {
    // Compact list view: one single-line preview per post. The first line of
    // the caption is the preview; date headers, media columns and secondary
    // metadata belong to the timeline and the drawer.
    const firstLine = (post.text.trim().split("\n")[0] ?? "").replace(/\s+/g, " ").trim();
    const preview =
      firstLine ||
      post.description?.replace(/\s+/g, " ").trim() ||
      `${kindLabel(post.kind)} · ${t("library.post.noCaption")}`;
    const day = dayLabel(at);
    return (
      <article className={`compact-item${selected ? " is-selected" : ""}`} onKeyDown={handleKeyDown}>
        <button
          type="button"
          className="row-cover"
          onClick={activate}
          aria-pressed={selecting ? selected : undefined}
          aria-label={postRowAria(post.author.name, post.platform, selecting)}
        />
        {selecting ? (
          <span className={`row-check${selected ? " is-on" : ""}`} aria-hidden="true">
            {selected ? <CheckIcon /> : null}
          </span>
        ) : null}
        <span className="compact-item-time">
          <span className="row-time" title={formatDateTime(at)}>
            {day === "Today" ? timeOfDay(at) : dayLabelText(day)}
          </span>
        </span>
        <span className="compact-item-platform">
          <PlatformChip platform={post.platform} context={post.context} />
        </span>
        <span className="compact-item-author-wrap">
          <button
            className="compact-item-author"
            onClick={(event) => {
              event.stopPropagation();
              onAuthor(post);
            }}
            title={t("library.a11y.showByAuthor", { name: post.author.name })}
          >
            <Highlighted text={post.author.name} parsed={parsed} />
          </button>
        </span>
        <span className="compact-item-text">
          <Highlighted text={snippetAround(preview, parsed, 220)} parsed={parsed} />
        </span>
        {badges}
      </article>
    );
  }

  return (
    <article className={`post-row${selected ? " is-selected" : ""}`} onKeyDown={handleKeyDown}>
      <button
        type="button"
        className="row-cover"
        onClick={activate}
        aria-pressed={selecting ? selected : undefined}
        aria-label={postRowAria(post.author.name, post.platform, selecting)}
      />
      {selecting ? (
        <span className={`row-check${selected ? " is-on" : ""}`} aria-hidden="true">
          {selected ? <CheckIcon /> : null}
        </span>
      ) : null}

      <div className="row-timecol">
        <span className="row-time" title={formatDateTime(at)}>
          {timeOfDay(at)}
        </span>
        {showDay ? <span className="row-daytext">{dayLabelText(dayLabel(at))}</span> : null}
        <span className="row-ago-inline">{ago(at)}</span>
      </div>

      <div className="row-body">
        <div className="row-meta">
          <RowTrail post={post} parsed={parsed} onAuthor={onAuthor} />
          {badges}
        </div>

        <p className={`row-text${hasText ? "" : " row-text--muted"}`}>
          {hasText ? <Highlighted text={snippet} parsed={parsed} /> : `${kindLabel(post.kind)} · ${t("library.post.noCaption")}`}
        </p>

        {hasThumb ? <Thumb post={post} broken={broken} onBroken={() => setBroken(true)} /> : null}

        <div className="row-foot">
          {post.tags.map((tag) => (
            <button
              key={tag}
              className="tag tag--button"
              onClick={(event) => {
                event.stopPropagation();
                onTag(tag);
              }}
            >
              #<Highlighted text={tag} parsed={parsed} />
            </button>
          ))}
          {post.url ? (
            <a
              className="icon-btn icon-btn-sm row-open"
              href={post.url}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => event.stopPropagation()}
              title={t("library.post.openTitle")}
            >
              <ExternalIcon aria-hidden="true" />
              <span className="sr-only">{t("library.post.openTitle")}</span>
            </a>
          ) : post.idQuality === "derived" ? (
            <span className="row-nolink">{t("library.post.noLink")}</span>
          ) : null}
          {post.viewMs > 0 ? (
            <span className="row-read" title={t("library.post.readTitle")}>
              {t("library.post.read", { duration: formatDuration(post.viewMs) })}
            </span>
          ) : null}
          {media.length > 0 ? (
            <span className="row-media-count">{mediaCountLabel(media, { failed: broken })}</span>
          ) : null}
          {stats.length > 0 ? (
            <span className="row-stats" aria-label={t("library.stats.aria")}>
              {stats.map((entry) => (
                <span className="row-stat" key={entry.key} title={`${formatStatFull(entry.value)} ${entry.label}`}>
                  {formatStatValue(entry.value)} {entry.label}
                </span>
              ))}
            </span>
          ) : null}
        </div>
      </div>
    </article>
  );
}
