import {
  buildDraft,
  discoverWithFallback,
  genericText,
  mediaFor,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
  type StatField,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { xiaohongshuPageForUrl, xiaohongshuPageTypeForUrl, xiaohongshuSurfaceForUrl } from "./pages";
import { extractXiaohongshuItem } from "./pages/card";
import { xiaohongshuFallbackItems } from "./fallback";

const CARD_SELECTOR = 'section.note-item, div.note-item, [class*="note-item"], section.live-item';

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

function onLivestreamRoom(): boolean {
  try {
    return xiaohongshuPageTypeForUrl(new URL(location.href)) === "livestream";
  } catch {
    return false;
  }
}

export const xiaohongshuAdapter: PlatformAdapter = {
  platform: "xiaohongshu",
  hosts: ["xiaohongshu.com", "rednote.com", "xhslink.com"],

  findItems(root) {
    return discoverXiaohongshuItems(root).items;
  },

  discoverItems(root, options) {
    return discoverXiaohongshuItems(root, options);
  },

  isItem(element) {
    if (onLivestreamRoom()) return element === element.ownerDocument.body;
    const active = activeDetailRoot(element.ownerDocument);
    if (active) return element === active;
    return element.matches(CARD_SELECTOR);
  },

  surface(url) {
    return xiaohongshuSurfaceForUrl(url);
  },

  extract(element): PostDraft | null {
    // Every contract page type owns an extractor module under ./pages. The URL
    // is read at extract time because Xiaohongshu navigates client-side.
    const page = xiaohongshuPageForUrl(new URL(location.href));
    if (page) return page.extract(element);
    // Routes outside the contract keep the old generic read; their surface
    // stays "unknown" as it always did.
    return extractXiaohongshuItem(element, "unknown");
  },

  describe() {
    return "Xiaohongshu / Rednote note grid + note detail";
  },
};

/** Diagnostic item discovery for the current Xiaohongshu route. */
export function discoverXiaohongshuItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  // A live room has no note cards: the room itself is the one live item.
  if (onLivestreamRoom()) {
    const doc = root instanceof Document ? root : root.ownerDocument;
    return structuredItemDiscovery(doc?.body ? [doc.body] : []);
  }
  // An open detail view is the note we want; the feed, recommendation cards,
  // hover previews and app-promo sidebar behind it are chrome.
  const detail = detailRootIn(root);
  if (detail) return structuredItemDiscovery([detail]);
  if (root instanceof HTMLElement) {
    const doc = root.ownerDocument;
    const active = activeDetailRoot(doc);
    if (active && !active.contains(root)) return structuredItemDiscovery([]);
  }

  const rawCards = Array.from(root.querySelectorAll<HTMLElement>(CARD_SELECTOR));
  const cards = notNested(rawCards);
  // Search and topic pages sometimes drop the note-item class entirely.
  return discoverWithFallback(
    () => cards,
    () => notNested(xiaohongshuFallbackItems(root)),
    {
      candidates: () => rawCards.length,
      accepted: () => cards.length,
      coverage: options.coverage,
    },
  );
}

export { locationFromLabel } from "./detailtext";
export type { XiaohongshuPage, XiaohongshuPageType } from "./pages";
export {
  XIAOHONGSHU_PAGES,
  xiaohongshuPageForUrl,
  xiaohongshuPageTypeForUrl,
  xiaohongshuSurfaceForUrl,
  extractXiaohongshuHomeItem,
  extractXiaohongshuSearchItem,
  extractXiaohongshuNoteItem,
  extractXiaohongshuDiscoveryItem,
  extractXiaohongshuProfileItem,
  extractXiaohongshuRedVideoItem,
  extractXiaohongshuRedVideoNoteItem,
  extractXiaohongshuLiveListItem,
  extractXiaohongshuLivestreamItem,
} from "./pages";
