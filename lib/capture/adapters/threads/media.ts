import { isVideoThumbnailUrl } from "../../adapter";
import type { MediaRef } from "../../../types";

/** True when the card itself (not a quoted post) contains a video player. */
function hasOwnVideo(element: HTMLElement, quote?: HTMLElement | null): boolean {
  return Array.from(element.querySelectorAll("video")).some((video) => {
    if (quote?.contains(video)) return false;
    const owner = video.closest("article");
    return !owner || owner === element;
  });
}

/**
 * Threads renders a video as a <video> player plus a plain <img> of its first
 * frame. That <img>'s efg tag says `video_first_frame_thumbnail`, so record it
 * as a poster (like the X adapter) instead of a gallery photo.
 */
function normalizeVideoThumbKind(media: MediaRef[]): MediaRef[] {
  return media.map((item) =>
    item.kind === "image" && isVideoThumbnailUrl(item.url) ? { ...item, kind: "poster" } : item,
  );
}

export { hasOwnVideo, normalizeVideoThumbKind };
