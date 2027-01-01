import { mediaFor } from "../../adapter";
import { firstPoster } from "../../../media";
import type { MediaRef } from "../../../types";

const GALLERY_SELECTOR = [
  '[class*="swiper"] img',
  '[class*="note-image"] img',
  'img[class*="note-image"]',
  '[class*="noteImage"] img',
  'img[class*="noteImage"]',
  '[data-e2e="note-image"] img',
  'img[data-e2e="note-image"]',
].join(", ");

const NON_GALLERY_SELECTOR =
  '[data-e2e="user-info"], [data-e2e="comment-list"], [data-e2e="related-video-list"], [class*="related-video"], [class*="comment-list"], [class*="recommend"], a[href*="/user/"]';

function imageUrl(img: HTMLImageElement): string {
  return img.currentSrc || img.src || img.getAttribute("data-src") || "";
}

/**
 * A /note/ detail page can be a multi-image note. Its slides live in a
 * swiper/gallery; gather them in DOM order instead of stopping at the cover
 * (which is all a video detail may use). Return only a real gallery: a
 * single-image layout must keep the old single-poster behavior.
 */
function galleryImages(element: HTMLElement): MediaRef[] {
  const byUrl = new Map<string, MediaRef>();
  const add = (img: HTMLImageElement) => {
    if (img.closest(NON_GALLERY_SELECTOR)) return;
    const url = imageUrl(img);
    if (!url || byUrl.has(url)) return;
    byUrl.set(url, { url, kind: "image" });
  };
  for (const img of Array.from(element.querySelectorAll<HTMLImageElement>(GALLERY_SELECTOR))) add(img);
  if (byUrl.size < 2) {
    // Some note layouts render plain <img> slides against the note CDN with
    // no gallery class; only accept those content-looking images.
    for (const img of Array.from(element.querySelectorAll<HTMLImageElement>("img"))) {
      if (!/tos-cn-p-0015|\/aweme-images\/|\/note\/[^/]+\.(?:jpe?g|png|webp)/i.test(imageUrl(img))) continue;
      add(img);
    }
  }
  return byUrl.size >= 2 ? Array.from(byUrl.values()) : [];
}

/** Douyin covers live on backgroundCover images, not video posters. */
function mediaOf(element: HTMLElement, options: { gallery?: boolean } = {}): MediaRef[] {
  if (options.gallery) {
    const gallery = galleryImages(element);
    if (gallery.length > 0) return gallery;
  }
  const coverImg =
    element.querySelector<HTMLImageElement>(
      'img.discover-video-card-img, img.backgroundCover, img[class*="backgroundCover"]',
    ) ??
    Array.from(element.querySelectorAll<HTMLImageElement>("img")).find((img) =>
      /backgroundcover|\/tos-cn-p-0015\//i.test(img.currentSrc || img.src),
    );
  if (coverImg) {
    const url = coverImg.currentSrc || coverImg.src;
    if (url) return [{ url, kind: "poster" }];
  }
  const poster = firstPoster(element);
  return poster ? [poster] : mediaFor(element).slice(0, 3);
}

export { mediaOf, galleryImages };
