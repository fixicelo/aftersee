import {
  authorIdFromHref,
  buildDraft,
  mediaFor,
  parseCompactCount,
  pickAuthor,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { isYoutubeLogoPlaceholder } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import type { PlayerResponse } from "./player";
import { playerThumbnailUrl } from "./player";

function thumbnails(element: HTMLElement, videoId?: string): MediaRef[] {
  const media = mediaFor(element)
    .filter((item) => /(?:^|\.)ytimg\.com/.test(item.url) && !isYoutubeLogoPlaceholder(item.url))
    // A recycled reel/card can still hold the previous video's poster.
    .filter((item) => posterBelongsTo(item.url, videoId));
  return media.filter((item) => item.kind !== "poster" || media.filter((other) => other.kind === "poster").length === 1);
}

/** Poster identity and size rank for a YouTube /vi/ thumbnail URL. */
function youtubePoster(url: string): { key: string; rank: number } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const match = /^\/vi(?:_webp)?\/([A-Za-z0-9_-]{6,})\/([A-Za-z0-9_]+)\.(?:jpe?g|png|webp|gif|avif)$/i.exec(
    parsed.pathname,
  );
  if (!match) return null;
  const variant = (match[2] ?? "").toLowerCase();
  const rank =
    variant === "maxresdefault"
      ? 60
      : variant === "sddefault"
        ? 50
        : variant === "hq720"
          ? 45
          : variant === "hqdefault"
            ? 40
            : variant === "mqdefault"
              ? 30
              : variant === "default"
                ? 20
                : 0;
  return { key: `youtube:${match[1]}`, rank };
}

/**
 * A watch-page recapture can happen while the DOM shows the new video but the
 * player/meta still hold the previous one (YouTube updates those later during
 * an SPA navigation). Never adopt a poster that names a different video.
 * Non-YouTube URLs and URLs without a video id are left alone.
 */
function posterBelongsTo(url: string, videoId: string | undefined): boolean {
  if (!videoId) return true;
  const poster = youtubePoster(url);
  return poster === null || poster.key === `youtube:${videoId}`;
}

function watchMedia(element: HTMLElement, player: PlayerResponse | null, videoId?: string): MediaRef[] {
  const existing = mediaFor(element).filter(
    (item) => /(?:^|\.)ytimg\.com/.test(item.url) && !isYoutubeLogoPlaceholder(item.url),
  ).filter((item) => posterBelongsTo(item.url, videoId));
  const candidate = playerThumbnailUrl(player, element.ownerDocument);
  const thumbnail = candidate && posterBelongsTo(candidate, videoId) ? candidate : undefined;
  const media: MediaRef[] = [];
  const positions = new Map<string, number>();
  const add = (item: MediaRef) => {
    const poster = youtubePoster(item.url);
    let key = item.url;
    if (!poster) {
      try {
        const parsed = new URL(item.url);
        key = `${parsed.pathname}${parsed.search}`;
      } catch {
        // Keep the raw URL as the key.
      }
    }
    key = poster ? poster.key : key;
    const at = positions.get(key);
    if (at !== undefined) {
      // Same artwork in another rendition: keep one poster, the largest one.
      if (poster && poster.rank > (youtubePoster(media[at]!.url)?.rank ?? 0)) media[at] = item;
      return;
    }
    positions.set(key, media.length);
    media.push(item);
  };
  if (thumbnail) add({ url: thumbnail, kind: "image" });
  for (const item of existing) add(item);
  if (media.length === 0 && videoId) {
    // SPA navigation can briefly leave neither player poster nor an <img> for
    // the new video. The id from the current URL is enough for a stable
    // poster, so the record never reuses the previous page's artwork.
    add({ url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, kind: "image" });
  }
  return media;
}


export { thumbnails, youtubePoster, watchMedia };
