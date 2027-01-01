import {
  discoverWithFallback,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import type { PostDraft, Surface } from "../../../types";
import { ITEM_SELECTOR, notNested } from "./shared";
import { extractThreadsCard } from "./pages/card";
import { isThreadsFallbackCard, threadsFallbackItems } from "./fallback";
import { extractThreadsHomeFeed } from "./pages/home";
import { threadsPageOf } from "./pages/page-type";
import { extractThreadsPostPermalink } from "./pages/post";
import { extractThreadsProfilePost } from "./pages/profile";
import { extractThreadsSavedPost } from "./pages/saved";
import { extractThreadsSearchResult } from "./pages/search";
import { extractThreadsShortPermalinkPost } from "./pages/t-post";
export { isThreadsFallbackCard } from "./fallback";

function threadsStructuredCandidates(root: ParentNode): HTMLElement[] {
  const articles = Array.from(root.querySelectorAll<HTMLElement>("article"));
  if (articles.length > 0) return articles;
  return Array.from(root.querySelectorAll<HTMLElement>('div[data-pressable-container="true"]'));
}

function threadsStructuredItems(root: ParentNode): HTMLElement[] {
  return notNested(threadsStructuredCandidates(root));
}

export function discoverThreadsItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  return discoverWithFallback(
    () => threadsStructuredItems(root),
    () => threadsFallbackItems(root),
    {
      candidates: () => threadsStructuredCandidates(root).length,
      coverage: options.coverage,
    },
  );
}

export const threadsAdapter: PlatformAdapter = {
  platform: "threads",
  hosts: ["threads.net", "threads.com"],

  findItems(root) {
    return discoverThreadsItems(root).items;
  },

  discoverItems(root, options) {
    return discoverThreadsItems(root, options);
  },

  isItem(element) {
    return element.matches(ITEM_SELECTOR);
  },

  surface(url): Surface {
    return threadsPageOf(url).surface;
  },

  extract(element): PostDraft | null {
    // Each contract page type has its own extractor module under ./pages. The
    // URL is read at extract time because Threads navigates client-side.
    const page = threadsPageOf(new URL(location.href));
    switch (page.type) {
      case "home":
        return extractThreadsHomeFeed(element, page);
      case "profile":
        return extractThreadsProfilePost(element, page);
      case "post":
        return extractThreadsPostPermalink(element, page);
      case "t-post":
        return extractThreadsShortPermalinkPost(element, page);
      case "search":
        return extractThreadsSearchResult(element, page);
      case "saved":
        return extractThreadsSavedPost(element, page);
      default:
        // A route the contract does not claim still reads as a generic Threads
        // card; it owns no page-level header views.
        return extractThreadsCard(element, page, { dropChromeCards: true, pageHeaderViews: false });
    }
  },

  describe() {
    return "article / data-pressable-container + /post/ links";
  },
};
