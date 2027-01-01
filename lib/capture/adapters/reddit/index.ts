import {
  discoverWithFallback,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import type { PostDraft, Surface } from "../../../types";
import { adRootFor, isAdElement, looksLikeAdCard } from "./ads";
import { AD_LABEL, ITEM_SELECTOR, attr } from "./shared";
import { extractRedditCard } from "./pages/card";
import { isRedditFallbackCard, redditFallbackItems } from "./fallback";
import { extractRedditHomePost } from "./pages/home";
import { extractRedditPost } from "./pages/post";
import { redditPageOf } from "./pages/page-type";
import { extractRedditProfilePost } from "./pages/profile";
import { extractRedditSavedPost } from "./pages/saved";
import { extractRedditSearchResult } from "./pages/search";
import { extractRedditSubredditPost } from "./pages/subreddit";
export { isRedditFallbackCard } from "./fallback";

function redditStructuredCandidates(root: ParentNode): HTMLElement[] {
  const items = Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  const labelNodes: HTMLElement[] = [];
  if (root instanceof HTMLElement && root.hasAttribute("aria-label")) labelNodes.push(root);
  for (const node of Array.from(root.querySelectorAll<HTMLElement>("[aria-label]"))) labelNodes.push(node);
  // Promoted cards are not always <shreddit-ad-post>: some surfaces wrap
  // them in a plain article whose only hint is an aria-label.
  for (const node of labelNodes) {
    if (!AD_LABEL.test(attr(node, "aria-label"))) continue;
    const ad = adRootFor(node);
    if (!items.includes(ad) && looksLikeAdCard(ad)) items.push(ad);
  }
  return items;
}

function redditStructuredItems(root: ParentNode): HTMLElement[] {
  return redditStructuredCandidates(root).filter((item) => !item.parentElement?.closest(ITEM_SELECTOR));
}

export function discoverRedditItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  return discoverWithFallback(
    () => redditStructuredItems(root),
    () => redditFallbackItems(root),
    {
      candidates: () => redditStructuredCandidates(root).length,
      coverage: options.coverage,
    },
  );
}

export const redditAdapter: PlatformAdapter = {
  platform: "reddit",
  hosts: ["reddit.com", "redd.it"],

  findItems(root) {
    return discoverRedditItems(root).items;
  },

  discoverItems(root, options) {
    return discoverRedditItems(root, options);
  },

  isItem(element) {
    if (element.matches(ITEM_SELECTOR)) return true;
    if (!(element instanceof HTMLElement)) return false;
    if (!AD_LABEL.test(attr(element, "aria-label"))) return false;
    return adRootFor(element) === element && looksLikeAdCard(element);
  },

  surface(url): Surface {
    return redditPageOf(url).surface;
  },

  extract(element): PostDraft | null {
    // Each contract page type owns an extractor module under ./pages. The URL
    // is read at extract time because Reddit navigates client-side.
    const page = redditPageOf(new URL(location.href));
    switch (page.type) {
      case "home":
        return extractRedditHomePost(element, page);
      case "subreddit":
        return extractRedditSubredditPost(element, page);
      case "post":
        return extractRedditPost(element, page);
      case "profile":
        return extractRedditProfilePost(element, page);
      case "search":
        return extractRedditSearchResult(element, page);
      case "saved":
        return extractRedditSavedPost(element, page);
      default:
        // A route the contract does not claim still reads as a generic Reddit
        // card; it simply has no page-specific context.
        return extractRedditCard(element, page);
    }
  },

  describe() {
    return "Reddit feed";
  },
};
