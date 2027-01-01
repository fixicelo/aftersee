import {
  discoverWithFallback,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { MediaRef, PostDraft, Surface } from "../../../types";
import { hasOwnStatus, ownStatus, showMoreClicked } from "./shared";
import { conversationStatusId, isAdCard } from "./stats";
import { posterMatchesVideo, waitForVideoMetadata } from "./media";
import { isShowMoreButton, SHOW_MORE_TEXT } from "./chrome";
import { extractXCard } from "./pages/card";
import { isXFallbackCard, xFallbackItems } from "./fallback";
import { xPageForUrl, xSurfaceForUrl } from "./pages";

export { X_PAGES, xPageForUrl, xPageTypeForUrl, xSurfaceForUrl } from "./pages";
export { isXFallbackCard } from "./fallback";
export type { XPage, XPageType } from "./pages";

/**
 * X renders post cards either as `article[data-testid="tweet"]` /
 * `[role="article"]` with an inner `time[datetime]`, or as presentational
 * `article` elements with plain `div[dir="auto"]` text and no stable test
 * ids. Any article that owns a /<handle>/status/<id> link is a post card.
 */
const ITEM_SELECTOR = 'article[data-testid="tweet"], article[role="article"], article';

function xStructuredItems(root: ParentNode): HTMLElement[] {
  const items = Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter(hasOwnStatus);
  return items.filter((item) => !items.some((other) => other !== item && other.contains(item)));
}

/**
 * Item discovery with a diagnostic split: the semantic card markers are the
 * normal (`structured`) path; crate/class changes fall back to permalink
 * anchors only when the primary path found nothing, reported as degraded.
 */
export function discoverXItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  return discoverWithFallback(
    () => xStructuredItems(root),
    () => xFallbackItems(root),
    {
      candidates: () => root.querySelectorAll(ITEM_SELECTOR).length,
      coverage: options.coverage,
    },
  );
}

/**
 * The adapter is the dispatcher. Each contract page type owns a file under
 * ./pages (URL shape, extractor and page context); this object keeps the
 * shared registry-level operations (finding cards, expanding "show more",
 * enriching video poster dimensions) and the public `xAdapter` export.
 */
export const xAdapter: PlatformAdapter = {
  platform: "x",
  hosts: ["x.com", "twitter.com"],

  findItems(root) {
    return discoverXItems(root).items;
  },

  discoverItems(root, options) {
    return discoverXItems(root, options);
  },

  isItem(element) {
    const node = element as HTMLElement;
    return node.matches?.(ITEM_SELECTOR) === true && hasOwnStatus(node);
  },

  surface(url): Surface {
    return xSurfaceForUrl(url);
  },

  isReply(element) {
    const id = conversationStatusId();
    if (!id) return false;
    const status = ownStatus(element);
    return status !== null && status.externalId !== id;
  },

  extract(element): PostDraft | null {
    const page = xPageForUrl(new URL(location.href));
    // Unknown routes keep the old "unknown" surface instead of dropping cards.
    return page ? page.extract(element) : extractXCard(element, { surface: "unknown" });
  },

  /**
   * Click a "Show more" / "顯示更多" expander once per button so the engine
   * can re-read the full tweet after its 800ms settle delay. The button is a
   * direct child of the tweet text block on X; click() dispatches the React
   * handler, and the WeakSet keeps dwell/exit/retry captures from spinning.
   */
  prepare(element) {
    const candidates: HTMLElement[] = [];
    for (const button of Array.from(element.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
      if (button.closest("a")) continue;
      if (button.getAttribute("aria-hidden") === "true" || button.hidden) continue;
      candidates.push(button);
    }
    // Prefer the live structure (a <button lang> directly inside the tweet's
    // div[dir="auto"] text block); only when it is absent fall back to the
    // localized "Show more" wording for older markup.
    const button =
      candidates.find((candidate) => isShowMoreButton(candidate)) ??
      candidates.find((candidate) =>
        SHOW_MORE_TEXT.test(normalizeWhitespace(candidate.innerText || candidate.textContent || "")),
      );
    if (!button || showMoreClicked.has(button)) return false;
    showMoreClicked.add(button);
    button.click();
    return true;
  },

  /**
   * I8: a video's poster dimensions come from `video.videoWidth/Height`,
   * which are 0 until metadata arrives. Re-read them once after the dwell
   * capture and fill missing poster dimensions when the video has them now.
   * Never blocks the capture path; returns null when nothing changed.
   */
  async enrich(draft, element) {
    const needsDims = (item: MediaRef): boolean =>
      item.kind === "poster" && (!item.width || !item.height);
    if (!draft.media.some(needsDims)) return null;
    const videos = Array.from(element.querySelectorAll<HTMLVideoElement>("video"));
    if (videos.length === 0) return null;
    if (!videos.some((video) => video.videoWidth > 0 && video.videoHeight > 0)) {
      await waitForVideoMetadata(videos);
    }
    if (!videos.some((video) => video.videoWidth > 0 && video.videoHeight > 0)) return null;
    let changed = false;
    const media = draft.media.map((item) => {
      if (!needsDims(item)) return item;
      const video = videos.find(
        (candidate) =>
          candidate.videoWidth > 0 &&
          candidate.videoHeight > 0 &&
          posterMatchesVideo(candidate, item.url),
      );
      if (!video) return item;
      changed = true;
      return { ...item, width: video.videoWidth, height: video.videoHeight };
    });
    return changed ? { ...draft, media } : null;
  },

  describe() {
    return isAdCard(document.body) ? "X feed (ads present)" : "X feed";
  },
};
