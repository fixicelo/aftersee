import {
  authorIdFromHref,
  buildDraft,
  excludeMedia,
  genericText,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped, isAvatarMediaUrl } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, LinkPreview, MediaRef, PostDraft, QuotedRef, Surface } from "../../../types";
import type { BlueskyQuote } from "./quote";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

/** A stable lookup key for matching an extracted media URL to its DOM node. */
function mediaPathKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const path = new URL(raw, location.href).pathname;
    try {
      return decodeURIComponent(path);
    } catch {
      return path;
    }
  } catch {
    return null;
  }
}

function srcsetUrls(srcset: string): string[] {
  return srcset
    .split(",")
    .map((part) => part.trim().split(/\s+/)[0] ?? "")
    .filter((part) => part.length > 0);
}

/**
 * Alt text for post media. `<img alt>` covers photos; videos expose their
 * description through `aria-labelledby`/`figcaption` (and their alt button).
 * The map is keyed by decoded URL path because the poster appears both as the
 * `<video poster>` and as a percent-encoded CSS background.
 */
function mediaAltMap(element: HTMLElement): Map<string, string> {
  const map = new Map<string, string>();
  const remember = (url: string | null | undefined, alt: string) => {
    const key = mediaPathKey(url);
    if (key && !map.has(key)) map.set(key, alt);
  };

  for (const img of Array.from(element.querySelectorAll<HTMLImageElement>("img"))) {
    if (img.closest(ITEM_SELECTOR) !== element) continue;
    const alt = (img.getAttribute("alt") ?? "").trim();
    if (!alt) continue;
    const candidates = [
      img.currentSrc,
      img.src,
      img.getAttribute("src") ?? "",
      img.getAttribute("data-src") ?? "",
      ...srcsetUrls(img.getAttribute("srcset") ?? ""),
      ...srcsetUrls(img.getAttribute("data-srcset") ?? ""),
    ];
    for (const raw of candidates) remember(raw, alt);
  }

  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    if (video.closest(ITEM_SELECTOR) !== element) continue;
    const figure = video.closest("figure");
    const labelledBy = `${video.getAttribute("aria-labelledby") ?? ""} ${
      figure?.getAttribute("aria-labelledby") ?? ""
    }`
      .split(/\s+/)
      .filter(Boolean);
    let captionNode: Element | null = null;
    for (const id of labelledBy) {
      const node = element.ownerDocument.getElementById(id);
      if (node && node !== video) {
        captionNode = node;
        break;
      }
    }
    const alt = (
      captionNode?.textContent ??
      figure?.querySelector("figcaption")?.textContent ??
      video.getAttribute("aria-label") ??
      ""
    ).trim();
    if (!alt) continue;
    remember(video.getAttribute("poster") ?? "", alt);
    remember(video.poster, alt);
    remember(figure?.querySelector<HTMLImageElement>("img")?.getAttribute("src") ?? "", alt);
  }
  return map;
}

function applyMediaFixes(media: MediaRef[], element: HTMLElement): MediaRef[] {
  const kept = media.filter((item) => !AVATAR_MEDIA_URL.test(item.url) && !isAvatarMediaUrl(item.url));
  const alts = mediaAltMap(element);
  // A video's poster is rendered as both `<video poster>` and an `<img>`. The
  // shared image extractor sees the <img> first and labels it "image"; when the
  // same path is the poster of a video in this item it is a poster, not a photo.
  const posterKeys = new Set<string>();
  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    const key = mediaPathKey(video.getAttribute("poster") ?? video.poster ?? "");
    if (key) posterKeys.add(key);
  }
  return kept.map((item) => {
    const key = mediaPathKey(item.url) ?? "";
    const mapped = alts.get(key);
    const alt = (mapped ?? item.alt ?? "").trim();
    const next: MediaRef = { ...item };
    if (next.kind === "image" && posterKeys.has(key)) next.kind = "poster";
    if (alt) next.alt = alt;
    else delete next.alt;
    return next;
  });
}

/** Seconds shown by the item's own <video>; quoted videos never count. */
function ownVideoDuration(element: HTMLElement, quoted: BlueskyQuote | null): number | undefined {
  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    if (video.closest(ITEM_SELECTOR) !== element) continue;
    if (quoted?.node.contains(video)) continue;
    const duration = Number(video.duration);
    if (Number.isFinite(duration) && duration > 0) return Math.round(duration * 1000) / 1000;
  }
  return undefined;
}

export { mediaPathKey, srcsetUrls, mediaAltMap, applyMediaFixes, ownVideoDuration };
