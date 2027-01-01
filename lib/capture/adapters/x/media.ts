import {
  authorAvatar,
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  isVideoThumbnailUrl,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { MAX_MEDIA_PER_POST } from "../../../validate";
import { extractMedia } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import { xSnowflakeTime } from "../../id-time";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { inNestedArticle } from "./shared";
import { NOISE_LINE, SHOW_MORE_TEXT, TRANSLATION_MARKER, UNAVAILABLE_QUOTE, VERIFIED_BADGE_LABEL } from "./chrome";

/**
 * X renders post cards either as `article[data-testid="tweet"]` /
 * `[role="article"]` with an inner `time[datetime]`, or as presentational
 * `article` elements with plain `div[dir="auto"]` text and no stable test
 * ids. Any article that owns a /<handle>/status/<id> link is a post card.
 */
const ITEM_SELECTOR = 'article[data-testid="tweet"], article[role="article"], article';
const STATUS_HREF = /^\/([A-Za-z0-9_]+)\/status\/(\d+)/;
const PROFILE_PATH = /^\/[A-Za-z0-9_]+$/;

const QUOTE_HOLDER_SELECTOR =
  '[data-testid="quoteTweet"], blockquote, [data-slot="embedded-tweet-frame"], div[role="link"], div[role="button"]';
/** The video player wrapper and the overlays it owns (credit, clock, controls).
 * They are chrome, never tweet text. */
const VIDEO_CHROME_SELECTOR =
  'video, [aria-label="Video"], [data-testid="videoPlayer"], [data-testid="videoComponent"]';
const MAX_QUOTE_FOLD_DEPTH = 3;
/** Video-player chrome ("00:00 / 00:37", "00:37") is not tweet copy. */
const MEDIA_CHROME = /^(?:\d{1,2}:\d{2}\s*(?:\/\s*\d{1,2}:\d{2})?\s*)+$/;
/** Media nodes this card owns (not its quoted post's, not another article's). */
function isOwnedMediaNode(element: HTMLElement, node: Element, quote?: HTMLElement | null): boolean {
  if (quote?.contains(node)) return false;
  if (inNestedArticle(element, node)) return false;
  const holder = node.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
  return !holder || holder === element || !element.contains(holder);
}

/** A player or <video> in the post body makes this a video post, even when
 * the only still in the media array is the player's poster/thumbnail image. */
function hasVideo(element: HTMLElement, quote?: HTMLElement | null): boolean {
  const candidates = Array.from(element.querySelectorAll<HTMLElement>(VIDEO_CHROME_SELECTOR));
  return candidates.some((node) => isOwnedMediaNode(element, node, quote));
}

/** True for the player itself and every overlay inside it. */
function inVideoChrome(node: Element): boolean {
  return Boolean(node.closest(VIDEO_CHROME_SELECTOR));
}

/**
 * X sometimes swaps the video poster for a plain `<img alt="Video thumbnail">`
 * before the player mounts. Its URL is still an amplify_video_thumb path, so
 * it is the video's poster, not gallery photo — and it dedupes with the
 * `<video poster>` by URL either way.
 */
function normalizeVideoThumbKind(media: MediaRef[]): MediaRef[] {
  return media.map((item) =>
    item.kind === "image" && (isVideoThumbnailUrl(item.url) || /^video thumbnail$/i.test(item.alt ?? ""))
      ? { ...item, kind: "poster" }
      : item,
  );
}

/**
 * `video.poster` is the raw poster URL; the MediaRef URL has been cleaned and
 * may differ only in the CDN size query (e.g. `&name=medium`). Compare both.
 */
function posterMatchesVideo(video: HTMLVideoElement, url: string): boolean {
  const raw = video.getAttribute("poster");
  if (!raw) return false;
  let absolute = raw;
  try {
    absolute = new URL(raw, location.href).href;
  } catch {
    // Keep the raw attribute for the comparison below.
  }
  return absolute === url || absolute.split("?")[0] === url.split("?")[0];
}

/**
 * `<video>` only exposes its intrinsic width/height after metadata loads.
 * Wait a bounded moment for `loadedmetadata` before giving up.
 */
function waitForVideoMetadata(videos: HTMLVideoElement[], timeoutMs = 1200): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      for (const video of videos) video.removeEventListener("loadedmetadata", onMetadata);
      resolve();
    };
    const onMetadata = (): void => {
      if (videos.some((video) => video.videoWidth > 0 && video.videoHeight > 0)) finish();
    };
    timer = setTimeout(finish, timeoutMs);
    for (const video of videos) video.addEventListener("loadedmetadata", onMetadata);
  });
}


export { isOwnedMediaNode, hasVideo, inVideoChrome, normalizeVideoThumbKind, posterMatchesVideo, waitForVideoMetadata };
