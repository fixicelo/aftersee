import { useState } from "react";
import { authorInitials } from "@/lib/author";
import { mediaForDisplay } from "@/lib/media";
import { postSeenAt } from "@/lib/search";
import type { CapturedPost } from "@/lib/types";
import { PlatformChip } from "@/lib/ui/PlatformChip";
import { safeImageSrc } from "@/lib/url";
import { useLocale } from "@/lib/i18n";
import { BookmarkFilledIcon, CheckIcon } from "@/lib/ui/icons";
import { useAgo } from "@/lib/ui/hooks";
import { kindLabel, postRowAria } from "./helpers";
import { MediaUnavailable } from "./MediaFallback";
import { useSnapshotFallback } from "./useSnapshotFallback";

/**
 * One square tile of the photo-timeline gallery. Every tile keeps the same
 * aspect ratio so rows stay flush, like a Google Photos date section.
 */
export default function PostCard({
  post,
  onOpen,
  selecting = false,
  selected = false,
  onToggleSelect,
  timeMode = "captured",
}: {
  post: CapturedPost;
  onOpen: (post: CapturedPost) => void;
  selecting?: boolean;
  selected?: boolean;
  onToggleSelect?: (post: CapturedPost) => void;
  timeMode?: "captured" | "seen";
}) {
  const at = timeMode === "seen" ? postSeenAt(post) : post.capturedAt;
  const ago = useAgo();
  const { t } = useLocale();
  const [broken, setBroken] = useState(false);
  const [avatarBroken, setAvatarBroken] = useState(false);
  const media = mediaForDisplay(post.media);
  const cover =
    media.find((item) => item.kind === "image") ??
    media.find((item) => item.kind === "poster") ??
    media.find((item) => item.kind === "video");
  const coverUrl = cover ? safeImageSrc(cover.url) : undefined;
  const snapshot = useSnapshotFallback(cover?.snapshot);
  const coverSrc = snapshot.src ?? coverUrl;
  const avatarUrl = !avatarBroken ? safeImageSrc(post.author.avatar) : undefined;
  const initials = authorInitials(post.author.name);
  const hasMedia = media.length > 0;
  const showCover = Boolean(coverSrc) && !broken && !snapshot.failed;
  const mediaUnavailable = hasMedia && !showCover;
  const isVideo = post.kind === "reel" || post.kind === "video" || media.some((item) => item.kind === "video");
  const hasText = post.text.trim().length > 0;

  const activate = () => {
    if (selecting) onToggleSelect?.(post);
    else onOpen(post);
  };

  return (
    <article
      className={`tile${hasMedia ? "" : " tile--text"}${mediaUnavailable ? " tile--unavailable" : ""}${selected ? " is-selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={selecting ? selected : undefined}
      aria-label={postRowAria(post.author.name, post.platform, selecting)}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      }}
    >
      {showCover ? (
        <img
          className="tile-img"
          src={coverSrc}
          alt={cover?.alt ?? ""}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => {
            if (cover?.snapshot && !snapshot.src) snapshot.load();
            else setBroken(true);
          }}
        />
      ) : mediaUnavailable ? (
        <MediaUnavailable compact className="tile-unavailable" note={t("library.media.failedNote")} />
      ) : hasText ? (
        <p className="tile-copy">{post.text}</p>
      ) : (
        <span className="tile-quote" aria-hidden="true">
          “
        </span>
      )}

      {mediaUnavailable ? null : <span className="tile-shade" aria-hidden="true" />}

      <span className="tile-top">
        <span className="tile-top-left">
          {avatarUrl ? (
            <img
              className="tile-avatar"
              src={avatarUrl}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setAvatarBroken(true)}
            />
          ) : (
            <span className="tile-avatar tile-avatar--fallback" aria-hidden="true">
              {initials}
            </span>
          )}
          <PlatformChip platform={post.platform} context={post.context} withLabel={false} compact />
        </span>
        <span className="tile-badges">
          {post.quoted ? (
            <span
              className="quote-pill"
              role="img"
              aria-label={t("library.quote.aria")}
              title={t("library.quote.title")}
            >
              “
            </span>
          ) : null}
          {post.isAd ? <span className="badge badge-ad">{t("library.badge.ad")}</span> : null}
          {post.saved ? (
            <span className="badge badge-saved" role="img" aria-label={t("library.badge.saved")}>
              <BookmarkFilledIcon />
            </span>
          ) : null}
          {isVideo ? <span className="tile-play" aria-hidden="true" /> : null}
        </span>
      </span>

      <span className="tile-meta">
        <span className="tile-author">{post.author.name}</span>
        <span className="tile-sub">
          {post.kind !== "post" && post.kind !== "unknown" ? kindLabel(post.kind) : ""}
          {post.kind !== "post" && post.kind !== "unknown" ? " · " : ""}
          {ago(at)}
        </span>
      </span>

      {selecting ? (
        <span className={`tile-check${selected ? " is-on" : ""}`} aria-hidden="true">
          {selected ? <CheckIcon /> : null}
        </span>
      ) : null}
    </article>
  );
}
