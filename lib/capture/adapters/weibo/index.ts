import {
  auditStructuredDiscovery,
  discoverWithFallback,
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import type { PostDraft, Surface } from "../../../types";
import { TV_DETAIL_SELECTOR, hasStatusLink, isWeiboDetailPage, isWeiboVideoDetailPage, isWeiboVideoPage, outermost } from "./links";
import { quotedFrom } from "./text";
import { expandControlOf, surfaceOf } from "./meta";
import { extractHomePost } from "./pages/home";
import { extractProfilePost } from "./pages/profile";
import { extractPostPermalink } from "./pages/post";
import { extractSearchResult } from "./pages/search";
import { weiboFallbackItems } from "./fallback";

const ITEM_SELECTOR = "article";
const FEED_LIST_SELECTOR = '[action-type="feed_list_item"]';

function outermostFeed(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(`${ITEM_SELECTOR}, ${FEED_LIST_SELECTOR}`));
}

export const weiboAdapter: PlatformAdapter = {
  platform: "weibo",
  hosts: ["weibo.com", "m.weibo.cn", "weibo.cn"],

  findItems(root) {
    return discoverWeiboItems(root).items;
  },

  discoverItems(root, options) {
    return discoverWeiboItems(root, options);
  },

  isItem(element) {
    if (element instanceof HTMLElement && element.matches(ITEM_SELECTOR) && hasStatusLink(element)) return true;
    return (
      element instanceof HTMLElement &&
      isWeiboVideoDetailPage(location.href) &&
      element.matches(TV_DETAIL_SELECTOR)
    );
  },

  extract(element): PostDraft | null {
    // Each contract page type owns an extractor file. This dispatcher only
    // classifies the current URL and forwards the card to that page type.
    const surface: Surface = surfaceOf(location.href);
    if (surface === "search") return extractSearchResult(element);
    if (surface === "profile") return extractProfilePost(element);
    if (surface === "post") return extractPostPermalink(element);
    return extractHomePost(element);
  },

  prepare(element) {
    const quoted = quotedFrom(element);
    const control = expandControlOf(element, quoted);
    if (!control) return false;
    control.click();
    return true;
  },

  surface(url) {
    return surfaceOf(url.href);
  },

  describe() {
    return "Weibo timeline";
  },
};

/** Diagnostic item discovery for the current Weibo route. */
export function discoverWeiboItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  const articleCandidates = outermost(Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)));
  const articles = articleCandidates.filter(hasStatusLink);
  if (articles.length > 0) {
    // Detail routes deliberately suppress the fallback, but a
    // real status article they do render remains the authoritative item.
    return isWeiboDetailPage(location.href) || isWeiboVideoPage(location.href)
      ? structuredItemDiscovery(articles)
      : auditStructuredDiscovery(structuredItemDiscovery(articles), () => weiboFallbackItems(root), {
          coverage: options.coverage,
        });
  }
  // The /tv/show detail page has no <article> at all; its caption/author/
  // metrics live in a hashed `Detail_wrap…` container next to the player.
  if (isWeiboVideoDetailPage(location.href)) {
    const details = Array.from(root.querySelectorAll<HTMLElement>(TV_DETAIL_SELECTOR));
    if (details.length > 0) return structuredItemDiscovery(outermost(details));
  }
  // The single-video player page has no status card; permalink fallback would
  // turn its fullscreen hint / recommended rail into "Unknown" junk posts.
  if (isWeiboVideoPage(location.href)) return structuredItemDiscovery([]);
  if (isWeiboDetailPage(location.href)) return structuredItemDiscovery([]);

  // Search results use Weibo's own list-item marker instead of <article>.
  const feedCandidates = outermostFeed(
    Array.from(root.querySelectorAll<HTMLElement>(FEED_LIST_SELECTOR)),
  );
  const feedItems = feedCandidates.filter(hasStatusLink);
  if (feedItems.length > 0) {
    return auditStructuredDiscovery(
      structuredItemDiscovery(feedItems),
      () => weiboFallbackItems(root),
      { coverage: options.coverage },
    );
  }

  return discoverWithFallback(
    () => [],
    () => weiboFallbackItems(root),
    {
      candidates: () => articleCandidates.length + feedCandidates.length,
      accepted: () => articles.length + feedItems.length,
      coverage: options.coverage,
    },
  );
}
