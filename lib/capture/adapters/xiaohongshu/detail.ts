import {
  buildDraft,
  findCardsByPermalinks,
  genericText,
  mediaFor,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import type { XhsStateNote } from "./state";
import { dedupeXhsMedia, stateAuthorFields, stateIsVideo, stateMedia, xhsAssetId } from "./state";

const CARD_SELECTOR = 'section.note-item, div.note-item, [class*="note-item"]';

/** Elements rendered inside/around the open note that are not the note. */
const NOISE_SELECTOR = [
  ".comment-item",
  '[class*="comment-item"]',
  ".comments-container",
  '[class*="comments-container"]',
  '[class*="comments-el"]',
  ".xhs-note-hover-preview",
  '[class*="hover-preview"]',
  'section.note-item',
  ".note-item",
  '[class*="recommend"]',
  '[class*="related-note"]',
  ".xhs-rednote-sidebar",
  '[class*="rednote-sidebar"]',
  '[class*="download-attribution"]',
  ".login-modal",
  '[class*="login-modal"]',
  ".share-popup",
  '[class*="share-popup"]',
].join(", ");

/** The detail view always renders the note's own title/description anchors. */
const DETAIL_ANCHOR_SELECTOR = "#detail-title, #detail-desc";
/** Detail-overlay containers; only present when a note detail is actually open. */
const DETAIL_CONTAINER_SELECTOR = "#noteContainer, .note-detail-mask, [class*='note-detail-mask']";

function notNested(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(CARD_SELECTOR));
}

/** True when `node` is (or sits inside) chrome nested within `root`. */
function inNoise(node: Element | null, root: HTMLElement): boolean {
  let current: Element | null = node;
  while (current && current !== root) {
    if (current.matches(NOISE_SELECTOR)) return true;
    current = current.parentElement;
  }
  return false;
}

/**
 * Find the element that owns the currently open note detail.
 *
 * The detail page is an overlay on top of the home feed, so the whole document
 * contains the recommendation cards, hover previews and app-promo sidebar as
 * well. Starting from `#detail-title` / `#detail-desc`, climb to the note's
 * own container — never above it into the feed.
 */
function detailRootFor(element: HTMLElement): HTMLElement | null {
  const anchor = element.matches(DETAIL_ANCHOR_SELECTOR)
    ? element
    : element.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (!anchor) {
    // Layouts without the #detail-* anchors still open a detail overlay; the
    // container id/class is only mounted when a note detail is on screen.
    if (element.matches(DETAIL_CONTAINER_SELECTOR)) return element;
    return element.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
  }

  let node: HTMLElement | null = anchor.parentElement;
  let fallback: HTMLElement | null = null;
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.matches("#noteContainer, .note-container, [class*='note-container']")) return node;
    if (
      node.matches(
        ".note-detail-mask, [class*='note-detail-mask'], .note-detail, [class*='note-detail'], .note-scroller, [class*='note-scroller']",
      )
    ) {
      fallback ??= node;
      if (node.matches(".note-detail-mask, [class*='note-detail-mask'], .note-detail, [class*='note-detail']")) {
        return node;
      }
    }
    if (node.matches(".note-content, [class*='note-content']")) fallback ??= node;
    // A detail overlay can live inside a feed card; that card is still chrome.
    if (node.matches(CARD_SELECTOR)) break;
    node = node.parentElement;
  }
  return fallback ?? anchor.closest<HTMLElement>(".note-content, [class*='note-content']") ?? anchor.parentElement;
}

function activeDetailRoot(doc: Document): HTMLElement | null {
  const anchor = doc.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (anchor) return detailRootFor(anchor);
  return doc.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
}

function detailRootIn(root: ParentNode): HTMLElement | null {
  if (root instanceof HTMLElement && root.matches(DETAIL_ANCHOR_SELECTOR)) {
    return detailRootFor(root);
  }
  const anchor = root.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (anchor) return detailRootFor(anchor);
  if (root instanceof HTMLElement && root.matches(DETAIL_CONTAINER_SELECTOR)) return root;
  return root.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
}

/* ------------------------------------------------------------------------- */
/* Detail page extraction                                                    */
/* ------------------------------------------------------------------------- */

function detailAuthor(element: HTMLElement, note: XhsStateNote | null = null): Author {
  const wrappers = Array.from(
    element.querySelectorAll<HTMLElement>(
      '.author-wrapper, .author-container, .author, [class*="author-wrapper"], [class*="author-container"]',
    ),
  ).filter((node) => !inNoise(node, element));
  const wrapper =
    wrappers.find(
      (node) =>
        node.querySelector('a[href*="/user/profile/"]') ||
        node.querySelector(".name, .user-name, .author-name, .username"),
    ) ??
    wrappers[0] ??
    element;

  const link =
    wrapper.querySelector<HTMLAnchorElement>('a[href*="/user/profile/"]') ??
    wrapper.querySelector<HTMLAnchorElement>('a[href*="/user/"]') ??
    Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/user/profile/"]')).find(
      (anchor) => !inNoise(anchor, element),
    ) ??
    null;

  const nameNode =
    wrapper.querySelector<HTMLElement>(
      '.name:not(.playback-name):not([class*="playback"]), .author-name, .user-name, .username, .user-info .name, [class*="author-name"], [class*="user-name"]',
    ) ??
    Array.from(
      element.querySelectorAll<HTMLElement>(".author-name, .user-name, .username, .user-info .name"),
    ).find((node) => !inNoise(node, element)) ??
    null;

  let name = (nameNode?.textContent ?? "").trim();
  if (!name && link) name = (link.textContent ?? "").trim();
  if (!name && wrapper !== element) {
    // Old layout puts the display name directly inside `.author-wrapper`.
    const raw = (wrapper.querySelector<HTMLElement>(".info")?.textContent ?? wrapper.textContent ?? "").trim();
    name = raw
      .replace(/^(?:关注|已关注|關注|已關注|follow|following)\s*/i, "")
      .replace(/\s*(?:关注|已关注|關注|已關注|follow|following)$/i, "")
      .trim();
  }
  const fromState = stateAuthorFields(note);
  if ((!name || /^(?:Unknown|未知)$/i.test(name)) && fromState.name) name = fromState.name;

  const href = link?.href ?? "";
  let handle: string | undefined;
  let url: string | undefined;
  if (href) {
    try {
      const pathname = new URL(href).pathname;
      handle = pathname.match(/\/user\/profile\/([^/]+)/)?.[1];
      url = `https://www.xiaohongshu.com${pathname}`;
    } catch {
      url = undefined;
    }
  }
  if (!handle && fromState.userId) {
    handle = fromState.userId;
    if (!url) url = `https://www.xiaohongshu.com/user/profile/${fromState.userId}`;
  }

  let avatar: string | undefined;
  const avatarSelectors = [
    '.author-wrapper img[class*="avatar"]',
    '.author-container img[class*="avatar"]',
    ".avatar img",
    'img[class*="avatar"]',
    ".author img",
  ];
  for (const selector of avatarSelectors) {
    const node = Array.from(wrapper.querySelectorAll<HTMLImageElement>(selector)).find(
      (img) => !inNoise(img, element),
    );
    if (node) {
      avatar = node.currentSrc || node.getAttribute("src") || undefined;
      if (avatar) break;
    }
  }
  if (!avatar) avatar = fromState.avatar;
  if (!avatar) {
    const byAlt = Array.from(element.querySelectorAll<HTMLImageElement>("img")).find(
      (img) =>
        !inNoise(img, element) && /author|avatar|头像|頭像|笔记作者/i.test(`${img.className} ${img.alt}`),
    );
    avatar = byAlt?.currentSrc || byAlt?.getAttribute("src") || undefined;
  }

  return {
    name: name || "Unknown",
    handle,
    url,
    avatar: safeHttpUrl(avatar) ?? undefined,
    id: handle,
  };
}

/**
 * LIVE-photo notes render their motion part as `<video class="live-video"
 * src="blob:…">` inside `.live-photo-contain`. Those are not videos; the note
 * is a carousel of stills (plus motion previews) and must stay `note`.
 */
function isLivePhotoVideo(video: Element): boolean {
  if (video.matches('.live-video, [class*="live-video"]')) return true;
  return Boolean(video.closest('[class*="live-photo"], [class*="livePhoto"], .live-video-wrapper'));
}

function detailIsVideo(element: HTMLElement, note: XhsStateNote | null = null): boolean {
  // The state's `type` is authoritative: real videos are `video`, LIVE-photo
  // notes are `normal`.
  const fromState = stateIsVideo(note);
  if (fromState !== undefined) return fromState;
  if (element.getAttribute("data-type") === "video") return true;
  if (element.matches('.video-player-media, [class*="video-player"]')) return true;
  if (element.querySelector('.player-container, .video-player-media, [class*="video-player"]')) return true;
  return Array.from(element.querySelectorAll("video")).some((video) => !isLivePhotoVideo(video));
}

function backgroundImageUrl(node: Element | null): string | undefined {
  if (!(node instanceof HTMLElement)) return undefined;
  const raw = node.style?.backgroundImage || node.getAttribute("style") || "";
  const match = raw.match(/url\((['"]?)(.*?)\1\)/i);
  return match?.[2] ? safeHttpUrl(match[2].trim()) : undefined;
}

const MEDIA_SCOPE_SELECTOR = [
  ".media-container",
  '[class*="media-container"]',
  ".note-media",
  '[class*="note-media"]',
  ".swiper",
  '[class*="swiper"]',
  '[class*="note-slider"]',
].join(", ");

function detailMedia(root: HTMLElement, isVideo: boolean, note: XhsStateNote | null = null): MediaRef[] {
  // The state's imageList is the complete, ordered slide list: the DOM
  // gallery mounts images lazily, so reading only loaded <img> nodes loses
  // most of a carousel. Fall back to the DOM when the state is unreadable.
  let refs: MediaRef[] = stateMedia(note, isVideo);
  if (refs.length === 0) {
    const scopes = Array.from(root.querySelectorAll<HTMLElement>(MEDIA_SCOPE_SELECTOR)).filter(
      (node) => !inNoise(node, root),
    );
    for (const scope of scopes) {
      const found = extractMediaScoped(scope, { limit: 24 });
      if (found.length > 0) {
        refs = found;
        break;
      }
    }

    if (refs.length === 0) {
      // Layouts without the media wrapper keep slides before the note copy.
      const content = root.querySelector<HTMLElement>(".note-content, [class*='note-content']");
      if (content) {
        const clone = content.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll(
            ".author, .author-wrapper, .author-container, .bottom-container, .date, .comments-container, .comment-item, [class*='comment'], button, .note-item, [class*='recommend'], [class*='hover-preview']",
          )
          .forEach((node) => node.remove());
        refs = extractMediaScoped(clone, { limit: 24 });
      }
    }
  }

  // One asset can appear several times in the state with different CDN
  // transforms (preview + default); fold those before the video handling so
  // the poster logic also sees a single variant per asset.
  refs = dedupeXhsMedia(refs);

  if (isVideo) {
    // A video note's cover is the poster; `<video src="blob:…">` is unplayable
    // after capture, so the stored media must be the cover image.
    refs = refs.map((item): MediaRef => (item.kind === "image" ? { ...item, kind: "poster" } : item));
    if (!refs.some((item) => item.kind === "poster")) {
      const cover =
        backgroundImageUrl(
          root.querySelector('.player-container, [class*="player-container"], [class*="video-player"]'),
        ) ??
        safeHttpUrl(root.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content) ??
        safeHttpUrl(
          root.ownerDocument.querySelector<HTMLMetaElement>('meta[property="og:image"], meta[name="og:image"]')
            ?.content,
        );
      if (cover && !refs.some((item) => xhsAssetId(item.url) === xhsAssetId(cover))) {
        refs = [{ url: cover, kind: "poster" }, ...refs];
      }
    }
  }

  return dedupeXhsMedia(refs);
}


export { detailAuthor, isLivePhotoVideo, detailIsVideo, backgroundImageUrl, MEDIA_SCOPE_SELECTOR, detailMedia };
