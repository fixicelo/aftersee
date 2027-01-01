import type { MediaRef } from "./types";
import { AVATAR_ALT_WORDS, escapeRegExp } from "./ui-vocab";

const AVATAR_HINT = /avatar|headshot|emoji|sprite/i;
// "profile"/"icon"/"logo" class names are too common on real photo containers
// (Facebook wraps post photos in profile-card-photo / icon wrappers), so those
// only count as avatars when the image also sits in author chrome.
const WEAK_AVATAR_HINT = /profile|icon|logo/i;
const AVATAR_ALT = new RegExp(
  [...AVATAR_ALT_WORDS, "profile picture", "profile photo", "avatar", "頭像", "头像"]
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join("|"),
  "iu",
);
// Platform CDNs put avatars and banners on their own paths. X in particular
// renders a post's avatar first, with no width/height attributes and alt="",
// so DOM-only heuristics miss it and the gallery cover becomes a face.
const AVATAR_URL =
  /\/profile_images\/|\/profile_banners\/|\/default_profile(?:_images)?\/|\/profileIcon[_-]|\/avatar_default(?:_\d+)?\.|\/avatars\/defaults\/|\/t51\.\d+-19\/|\/\/emoji\.redditmedia\.com\//i;
// Facebook serves emoji, reactions and other UI glyphs from rsrc.php on the
// static CDN. They are page chrome (a 16px smiley next to a reaction count),
// never post media, even when no width/height attributes are present.
const UI_ASSET_URL = /^https?:\/\/static\.(?:[a-z0-9-]+\.)*fbcdn\.net\/rsrc\.php\//i;
// YouTube serves its square site logo as the generic og:image while a watch
// page hydrates, and after an SPA navigation leaves a stale <head> behind.
// That is page chrome, not the video's poster.
const YOUTUBE_LOGO_ASSET = /^https?:\/\/(?:[a-z0-9-]+\.)*youtube\.com\/img\/desktop\/yt_1200\.png(?:[?#]|$)/i;
const MIN_SIDE = 48;

function parseSrcset(srcset: string): string | null {
  const candidates = srcset
    .split(",")
    .map((part) => {
      const [url, descriptor] = part.trim().split(/\s+/);
      if (!url) return null;
      const width = descriptor?.endsWith("w") ? Number.parseFloat(descriptor) : 0;
      const density = descriptor?.endsWith("x") ? Number.parseFloat(descriptor) * 1000 : 0;
      return { url, score: width || density };
    })
    .filter((value): value is { url: string; score: number } => value !== null);

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url ?? null;
}

function cleanUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value || value.startsWith("data:") || value.startsWith("blob:")) return null;
  try {
    const url = new URL(value, globalThis.location?.href ?? "https://www.facebook.com");
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function isAvatar(img: Element): boolean {
  const sources = [
    img.getAttribute("src"),
    img.getAttribute("srcset"),
    img.getAttribute("data-src"),
    img.getAttribute("data-srcset"),
  ]
    .filter(Boolean)
    .join(" ");
  if (isAvatarMediaUrl(sources)) return true;
  // Reddit tags its author avatar with a slot instead of an avatar URL.
  if (img.closest('[slot="author-avatar"], [data-testid="author-avatar"]')) return true;
  const alt = img.getAttribute("alt") ?? "";
  if (AVATAR_ALT.test(alt)) return true;

  const image = img as HTMLImageElement;
  const width = Number(img.getAttribute("width") || image.naturalWidth || 0);
  const height = Number(img.getAttribute("height") || image.naturalHeight || 0);
  const sized = width > 0 && height > 0;
  if (sized && Math.min(width, height) <= MIN_SIDE) return true;
  if (sized && Math.abs(width / height - 1) < 0.01 && width <= 96) return true;

  const parentLink = img.closest('a[href*="/stories/"], a[href*="/profile"], a[href*="/@"]');
  if (parentLink && Math.min(width || 999, height || 999) <= 96) return true;

  // Large (or at least explicitly sized) images are post content even when
  // their class says "profile-card-photo" or "icon": Facebook/Instagram wrap
  // real photos in container classes whose hints look like avatar chrome.
  if (sized) return false;
  // A responsive srcset is a content image, not a 40px avatar sprite.
  if (img.hasAttribute("srcset") || img.hasAttribute("data-srcset")) return false;
  const hint = `${img.getAttribute("class") ?? ""} ${img.id ?? ""} ${img.getAttribute("data-testid") ?? ""} ${img.getAttribute("slot") ?? ""}`;
  if (AVATAR_HINT.test(hint) && !/photo|media|content/i.test(hint)) return true;
  if (!WEAK_AVATAR_HINT.test(hint)) return false;
  return Boolean(
    img.closest(
      'a[href*="/profile"], a[href*="/@"], header, [role="banner"], [data-testid="author-avatar"]',
    ),
  );
}

/** True for CDN paths that are author avatars or profile banners, not post media. */
export function isAvatarMediaUrl(raw: string | null | undefined): boolean {
  return Boolean(raw && (AVATAR_URL.test(raw) || UI_ASSET_URL.test(raw)));
}

/** YouTube's site-logo og:image placeholder (never actual post media). */
export function isYoutubeLogoPlaceholder(raw: string | null | undefined): boolean {
  return Boolean(raw && YOUTUBE_LOGO_ASSET.test(raw));
}

/**
 * Stored records can contain an avatar as their first media item.
 * Filter at render time so the gallery cover cannot become a face — or the
 * YouTube site logo from a page that was still hydrating when it was captured.
 */
export function mediaForDisplay(media: MediaRef[]): MediaRef[] {
  return media.filter((item) => !isAvatarMediaUrl(item.url) && !isYoutubeLogoPlaceholder(item.url));
}

function imageRef(img: HTMLImageElement): MediaRef | null {
  const fromSrcset = parseSrcset(img.getAttribute("srcset") || img.getAttribute("data-srcset") || "");
  const lazy =
    img.getAttribute("data-src") ?? img.getAttribute("data-lazy-src") ?? img.getAttribute("data-original");
  // A loaded image has already picked its winner in `currentSrc`. A lazy
  // image that has not loaded yet (naturalWidth 0, or a data: placeholder in
  // `currentSrc`) must prefer the real URL hiding in data-src / srcset.
  const loaded = imageNaturalWidth(img) > 0;
  const candidates = loaded
    ? [fromSrcset, img.currentSrc, img.getAttribute("src"), lazy]
    : [fromSrcset, lazy, img.currentSrc, img.getAttribute("src")];
  let url: string | null = null;
  for (const candidate of candidates) {
    url = cleanUrl(candidate);
    if (url) break;
  }
  if (!url) return null;
  const width = Number(img.naturalWidth || img.getAttribute("width") || 0) || undefined;
  const height = Number(img.naturalHeight || img.getAttribute("height") || 0) || undefined;
  return {
    url,
    kind: "image",
    alt: img.getAttribute("alt") ?? undefined,
    width,
    height,
  };
}

function imageNaturalWidth(img: HTMLImageElement): number {
  return Number(img.naturalWidth ?? 0) || 0;
}

/**
 * Collect distinct images/posters in DOM order. Avatars, icons and 1px
 * trackers are filtered so the archive stays about the post itself.
 */
export function extractMedia(root: Element, limit = 12): MediaRef[] {
  return extractMediaScoped(root, { limit });
}

export interface MediaScope {
  /**
   * Selector for an embedded card (quoted tweet, repost, crosspost). Images
   * inside a nested owner belong to that card, not to `root`; without this a
   * quote's photos are misattributed to the quoting post.
   */
  ownerSelector?: string;
  limit?: number;
  /** Optional per-node filter for cards that must ignore images outside the post. */
  filterElement?: (node: Element) => boolean;
}

function isInsideNestedOwner(root: Element, node: Element, ownerSelector?: string): boolean {
  if (!ownerSelector) return false;
  const owner = node.closest(ownerSelector);
  return Boolean(owner && owner !== root);
}

export function extractMediaScoped(root: Element, scope: MediaScope = {}): MediaRef[] {
  const limit = scope.limit ?? 12;
  const { ownerSelector, filterElement } = scope;
  const out: MediaRef[] = [];
  const seen = new Set<string>();

  const push = (ref: MediaRef | null) => {
    if (!ref || out.length >= limit) return;
    const key = mediaKey(ref.url);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(ref);
  };

  for (const img of Array.from(root.querySelectorAll("img"))) {
    if (isInsideNestedOwner(root, img, ownerSelector)) continue;
    if (filterElement && !filterElement(img)) continue;
    if (isAvatar(img)) continue;
    const width = Number(img.getAttribute("width") ?? 0);
    const height = Number(img.getAttribute("height") ?? 0);
    if (width > 0 && height > 0 && width * height < 40 * 40) continue;
    push(imageRef(img));
  }

  // Some cards (notably Facebook photo posts) lazy-load the main picture as
  // a CSS background instead of an <img>. Read the inline style directly so
  // the image is not lost when no `<img>` exists yet.
  const styled = [
    // Match `url` without the parenthesis: some selector engines fail to
    // match attribute values containing "("; the regex below filters them.
    ...(root.matches?.('[style*="url"]') ? [root] : []),
    ...Array.from(root.querySelectorAll<HTMLElement>('[style*="url"]')),
  ];
  for (const node of styled) {
    if (isInsideNestedOwner(root, node, ownerSelector)) continue;
    if (filterElement && !filterElement(node)) continue;
    const hint = `${node.getAttribute("class") ?? ""} ${node.id ?? ""} ${node.getAttribute("data-testid") ?? ""}`;
    if (AVATAR_HINT.test(hint) && !/photo|media|content/i.test(hint)) continue;
    const rect = node.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0 && Math.min(rect.width, rect.height) <= MIN_SIDE) continue;
    const style = node.getAttribute("style") ?? "";
    const matches = style.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi);
    for (const match of matches) {
      const url = cleanUrl(match[2]);
      if (!url || isAvatarMediaUrl(url)) continue;
      push({
        url,
        kind: "image",
        alt: node.getAttribute("aria-label") ?? undefined,
      });
    }
  }

  for (const video of Array.from(root.querySelectorAll("video"))) {
    if (isInsideNestedOwner(root, video, ownerSelector)) continue;
    if (filterElement && !filterElement(video)) continue;
    const poster = cleanUrl(video.getAttribute("poster"));
    if (poster) push({ url: poster, kind: "poster", width: video.videoWidth || undefined, height: video.videoHeight || undefined });
    // A loaded video can expose only its resolved `currentSrc` (src assigned
    // from script, or a <source> the browser picked); the attribute alone
    // misses those videos.
    const src = cleanUrl(
      video.getAttribute("src") ||
        video.querySelector("source")?.getAttribute("src") ||
        video.currentSrc,
    );
    if (src && !poster) push({ url: src, kind: "video" });
  }

  return out;
}

/**
 * CDNs hand out the same picture at several size/file-name suffixes
 * (`?width=640&format=pjpg`), so the pathname is the stable identity. Reddit
 * is the exception: image posts list `i.redd.it/<id>.png` next to the sized
 * `preview.redd.it/<slug>-v0-<id>.png?width=640...`, so both must resolve to
 * the same media id.
 */
export function mediaDedupeKey(raw: string): string {
  return mediaKey(raw);
}

function mediaKey(raw: string): string {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^www\./, "");
    if (/(?:^|\.)redd\.it$/.test(host) || host === "preview.redditmedia.com") {
      const file = parsed.pathname.split("/").pop() ?? "";
      const id =
        file.match(/-v\d+-([a-z0-9]{6,})(?:\.[a-z0-9]+)?$/i)?.[1] ??
        file.match(/^([a-z0-9]{6,})(?:\.[a-z0-9]+)?$/i)?.[1];
      if (id) return `redd.it:${id.toLowerCase()}`;
    }
    return parsed.pathname;
  } catch {
    return raw;
  }
}

/** Best-effort poster for a video that has not started playing yet. */
export function firstPoster(root: Element): MediaRef | null {
  const poster = root.querySelector("video[poster]")?.getAttribute("poster");
  const url = cleanUrl(poster);
  return url ? { url, kind: "poster" } : null;
}

/** Media of the embedded card only, used to fill `QuotedRef.media`. */
export function extractQuotedMedia(root: Element, ownerSelector: string, limit = 6): MediaRef[] {
  const nested = Array.from(root.querySelectorAll(ownerSelector)).find((node) => node !== root);
  if (!nested) return [];
  return extractMediaScoped(nested, { limit });
}

/** Test seam. */
export const __mediaInternals = { parseSrcset, cleanUrl, isAvatar };
