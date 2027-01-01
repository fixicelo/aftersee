import {
  auditStructuredDiscovery,
  discoverWithFallback,
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import type { PostDraft } from "../../../types";
import { permalinkOf } from "./links";
import {
  CARD_SELECTOR,
  DETAIL_SELECTOR,
  FEED_SELECTOR,
  outermostWithin,
  scopedQuery,
} from "./shared";
import { douyinPageOf, isLoginOnly, type DouyinPageContext } from "./pages/common";
import { extractHomePost } from "./pages/home";
import { extractNoteDetail } from "./pages/note";
import { extractSearchResult } from "./pages/search";
import { extractProfilePost } from "./pages/user";
import { extractVideoDetail } from "./pages/video";
import { douyinFallbackItems } from "./fallback";

/** URL → page type. Each contract page type owns its extractor file. */
function dispatch(element: HTMLElement, page: DouyinPageContext): PostDraft | null {
  switch (page.page) {
    case "video":
      return extractVideoDetail(element, page);
    case "note":
      return extractNoteDetail(element, page);
    case "user":
      return extractProfilePost(element, page);
    case "search":
      return extractSearchResult(element, page);
    default:
      return extractHomePost(element, page);
  }
}

export const douyinAdapter: PlatformAdapter = {
  platform: "douyin",
  hosts: ["douyin.com"],

  findItems(root) {
    return discoverDouyinItems(root).items;
  },

  discoverItems(root, options) {
    return discoverDouyinItems(root, options);
  },

  isItem(element) {
    if (!(element instanceof HTMLElement)) return false;
    if (element.matches(`${DETAIL_SELECTOR}, ${FEED_SELECTOR}, ${CARD_SELECTOR}`)) return true;
    // Do not track a whole page wrapper that merely contains cards; the cards
    // themselves are discovered through findItems(root).
    if (element.querySelector(`${DETAIL_SELECTOR}, ${FEED_SELECTOR}, ${CARD_SELECTOR}`)) return false;
    return Boolean(permalinkOf(element));
  },

  extract(element): PostDraft | null {
    return dispatch(element, douyinPageOf(location.href));
  },

  surface(url) {
    return douyinPageOf(url.href).surface;
  },

  describe() {
    return "Douyin feed";
  },
};

/** Diagnostic item discovery for the current Douyin route. */
export function discoverDouyinItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  const page = douyinPageOf(location.href);
  // Dedicated video page: the whole post is one detail root (its page also
  // contains recommended videos, which must not be captured as separate cards).
  const detail = outermostWithin(scopedQuery(root, DETAIL_SELECTOR));
  if (detail.length > 0) {
    return page.detail
      ? structuredItemDiscovery(detail)
      : auditStructuredDiscovery(structuredItemDiscovery(detail), () => douyinFallbackItems(root), {
          coverage: options.coverage,
        });
  }

  // Detail modal / feed: the playing card is a feed-item (possibly inside a
  // portal or a dialog). Works both on the feed and on `?modal_id=` pages.
  const rawFeeds = outermostWithin(scopedQuery(root, FEED_SELECTOR));
  const feeds = rawFeeds.filter((item) => !isLoginOnly(item));
  if (feeds.length > 0) {
    return page.detail
      ? structuredItemDiscovery(feeds)
      : auditStructuredDiscovery(structuredItemDiscovery(feeds), () => douyinFallbackItems(root), {
          coverage: options.coverage,
        });
  }

  // Jingxuan waterfall cards have no anchor: ids live on data attributes and
  // plain-div hrefs.
  const cards: HTMLElement[] = scopedQuery(root, CARD_SELECTOR);
  for (const holder of scopedQuery(root, "[data-e2e-vid]")) {
    cards.push(
      holder.closest<HTMLElement>(`${FEED_SELECTOR}, ${DETAIL_SELECTOR}, ${CARD_SELECTOR}`) ?? holder,
    );
  }
  const rawCards = outermostWithin(cards);
  const candidates = rawCards.filter((item) => !isLoginOnly(item));
  if (candidates.length > 0) {
    return page.detail
      ? structuredItemDiscovery(candidates)
      : auditStructuredDiscovery(structuredItemDiscovery(candidates), () => douyinFallbackItems(root), {
          coverage: options.coverage,
        });
  }

  return discoverWithFallback(
    () => [],
    () => douyinFallbackItems(root),
    {
      candidates: () => detail.length + rawFeeds.length + rawCards.length,
      coverage: options.coverage,
    },
  );
}
