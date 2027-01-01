import {
  auditStructuredDiscovery,
  discoverWithFallback,
  findCardsByPermalinks,
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import type { PostDraft } from "../../../types";
import { ITEM_SELECTOR, outermost, surfaceOf } from "./player";
import { isMixCard } from "./cards";
import { extractYoutubeHome } from "./pages/home";
import { extractYoutubeSubscriptions } from "./pages/subscriptions";
import { extractYoutubeWatch, enrichYoutubeWatch } from "./pages/watch";
import { extractYoutubeShorts } from "./pages/shorts";
import { extractYoutubeSearch } from "./pages/search";
import { extractYoutubeChannel } from "./pages/channel";
import { youtubePageType, type YoutubePageType } from "./pages/page-type";

const YOUTUBE_CONTAINER_SELECTOR = [
  "ytd-app",
  "ytd-page-manager",
  "ytd-browse",
  "ytd-watch-flexy",
  "ytd-shorts",
  "ytd-search",
  "ytd-rich-grid-renderer",
  "ytd-rich-section-renderer",
  "ytd-section-list-renderer",
  "ytd-item-section-renderer",
  "ytd-shelf-renderer",
  "ytd-two-column-browse-results-renderer",
  "ytm-browse",
  "main",
  "[role='main']",
  "#main",
  "#primary",
  "#secondary",
  "#columns",
  "#contents",
  "#page-manager",
  "#app",
  "#root",
].join(", ");

/**
 * Structural acceptance for the permalink fallback. Normal cards still match
 * the semantic selector; a renamed card wrapper is recognised by its video
 * heading/media while feed wrappers, playlists and page chrome stay rejected.
 */
function isYoutubeChrome(element: HTMLElement): boolean {
  if (
    element.closest(
      "header, nav, footer, aside, ytd-masthead, #masthead-container, ytd-comments, ytd-comment-thread-renderer, ytd-comment-view-model, #comments, [role='navigation'], [role='complementary'], [role='banner'], [role='contentinfo']",
    )
  ) {
    return true;
  }
  let current: Element | null = element;
  while (current && current.tagName !== "BODY") {
    const marker = `${current.getAttribute("class") ?? ""} ${current.id ?? ""}`;
    if (/(?:^|[\s_-])(?:comments?|recommend(?:ation|ations|ed)?|related|sidebar)(?:$|[\s_-])/i.test(marker)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function isYoutubeFallbackCard(element: HTMLElement): boolean {
  if (element.matches(YOUTUBE_CONTAINER_SELECTOR) || element.matches("body, html, a, h1, h2, h3")) {
    return false;
  }
  if (isYoutubeChrome(element)) return false;
  if (isMixCard(element)) return false;
  if (element.matches(ITEM_SELECTOR)) return true;
  if (!element.matches("div, article, li, section")) return false;
  // A page wrapper around a still-intact card must not become the item.
  if (element.querySelector(ITEM_SELECTOR)) return false;
  const title = Array.from(element.querySelectorAll("#video-title, #video-title-link, h1, h2, h3"))
    .map((node) => (node.textContent ?? "").trim())
    .find(Boolean);
  if (!title) return false;
  return Boolean(
    element.querySelector(
      "img, video, ytd-thumbnail, yt-thumbnail-view-model, #thumbnail, #metadata-line, ytd-channel-name, #channel-name, a[href*='/@'], a[href*='/channel/'], a[href*='/shorts/']",
    ),
  );
}

function findStructuredYoutubeItems(root: ParentNode): { items: HTMLElement[]; candidates: number } {
  const found = Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  return {
    items: outermost(found).filter((item) => !isMixCard(item)),
    candidates: found.length,
  };
}

/**
 * Normal semantic discovery first. The permalink heuristic only rescues list
 * surfaces when every semantic card disappeared; watch/shorts pages are
 * detail players and must never promote their sidebar/recommendation links
 * into feed items.
 */
export function discoverYoutubeItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  const structured = findStructuredYoutubeItems(root);
  const page = youtubePageType(location.href);
  const detailSurface = page === "watch" || page === "shorts";
  const collectFallback = () =>
    detailSurface
      ? []
      : findCardsByPermalinks(root, "youtube", {
          minHeight: 0,
          minText: 1,
          useTextContent: true,
          accept: isYoutubeFallbackCard,
        });
  if (structured.items.length > 0) {
    return auditStructuredDiscovery(structuredItemDiscovery(structured.items), collectFallback, {
      coverage: options.coverage,
    });
  }
  if (detailSurface) return structuredItemDiscovery([]);

  const fallbackItems = collectFallback();
  return discoverWithFallback(
    () => [],
    () => fallbackItems,
    { candidates: () => structured.candidates, coverage: options.coverage },
  );
}

/**
 * One extractor per page type. `extractYoutubePage` dispatches on the URL;
 * the element shape only distinguishes the watch page's main metadata from
 * its cards.
 */
const PAGE_EXTRACTORS: Record<YoutubePageType, (element: HTMLElement) => PostDraft | null> = {
  home: extractYoutubeHome,
  subscriptions: extractYoutubeSubscriptions,
  watch: extractYoutubeWatch,
  shorts: extractYoutubeShorts,
  search: extractYoutubeSearch,
  channel: extractYoutubeChannel,
};

export function extractYoutubePage(element: HTMLElement): PostDraft | null {
  if (element.matches("ytd-watch-metadata")) return extractYoutubeWatch(element);
  return PAGE_EXTRACTORS[youtubePageType(location.href)](element);
}

export const youtubeAdapter: PlatformAdapter = {
  platform: "youtube",
  hosts: ["youtube.com", "m.youtube.com", "youtu.be"],

  findItems(root) {
    return discoverYoutubeItems(root).items;
  },

  discoverItems(root, options) {
    return discoverYoutubeItems(root, options);
  },

  isItem(element) {
    return element.matches(ITEM_SELECTOR) && !isMixCard(element as HTMLElement);
  },

  extract(element): PostDraft | null {
    return extractYoutubePage(element);
  },

  surface(url) {
    return surfaceOf(url.href);
  },

  async enrich(draft, element) {
    return enrichYoutubeWatch(draft, element);
  },

  describe() {
    return "YouTube video feeds";
  },
};
