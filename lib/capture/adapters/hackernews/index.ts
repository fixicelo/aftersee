import {
  auditStructuredDiscovery,
  safeHttpUrl,
  discoverWithFallback,
  findCardsByPermalinks,
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import type { PostDraft } from "../../../types";
import { ITEM_SELECTOR } from "./shared";
import { isStoryRow } from "./row";
import { isItemHref, itemPermalink } from "./links";
import { surfaceOf } from "./surfaces";
import { extractHackerNewsHome } from "./pages/home";
import { extractHackerNewsItem } from "./pages/item";
import { extractHackerNewsUser, findHackerNewsProfile, isHackerNewsProfile } from "./pages/user";
import { hackerNewsPageType, type HackerNewsPageType } from "./pages/page-type";

/**
 * One extractor per page type. `extractHackerNewsPage` dispatches to the
 * extractor selected by the URL.
 */
const PAGE_EXTRACTORS: Record<HackerNewsPageType, (element: HTMLElement) => PostDraft | null> = {
  home: extractHackerNewsHome,
  item: extractHackerNewsItem,
  user: extractHackerNewsUser,
};

export function extractHackerNewsPage(element: HTMLElement): PostDraft | null {
  return PAGE_EXTRACTORS[hackerNewsPageType(location.href)](element);
}

function fallbackTitleAnchor(row: HTMLElement): HTMLAnchorElement | null {
  if (!row.querySelector("td.title, span.titleline")) return null;
  return (
    Array.from(row.querySelectorAll<HTMLAnchorElement>("td.title a, span.titleline a")).find(
      (anchor) => {
        const href = (anchor.getAttribute("href") ?? "").trim();
        if (!href || anchor.closest(".sitebit, .comhead")) return false;
        if (/^(?:vote|user|from|hide|fave|reply|flag|unvote|delete|logout|login)\?/.test(href)) return false;
        // A story title points either at its own HN item (self post) or at
        // an absolute outbound article. Site navigation and bare/in-page
        // links in a title cell are not story rows.
        const storyLink = isItemHref(href) || (!href.startsWith("/") && !href.startsWith("#") && safeHttpUrl(href) !== null);
        return storyLink && (anchor.textContent ?? "").trim().length > 0;
      },
    ) ?? null
  );
}

/**
 * Fallback rows keep Hacker News' own story-row shape. A profile table,
 * comment row, poll option, or header row has no title cell/link and is never
 * accepted, even when its non-semantic markup happens to contain an item link.
 */
function isHackerNewsFallbackRow(element: HTMLElement): boolean {
  if (element.tagName !== "TR" || element.matches(".comtr, .comment, .fatitem")) return false;
  if (!element.querySelector(":scope > td")) return false;
  if (element.querySelector("tr")) return false;
  if (!fallbackTitleAnchor(element)) return false;
  return itemPermalink(element) !== null;
}

function findHackerNewsFallbackItems(root: ParentNode): HTMLElement[] {
  // Self posts link their own title straight to item?id=….
  const selfPosts = findCardsByPermalinks(root, "hackernews", {
    minHeight: 0,
    minText: 1,
    useTextContent: true,
    accept: isHackerNewsFallbackRow,
  });
  // Link posts keep item?id=… only in their following subtext row. Recognise
  // the title row structurally, while still requiring its own numeric id.
  const rows = Array.from(root.querySelectorAll<HTMLElement>("tr"));
  if (root instanceof HTMLElement && root.tagName === "TR") rows.unshift(root);
  const found = [...selfPosts, ...rows.filter(isHackerNewsFallbackRow)];
  return Array.from(new Set(found)).sort((a, b) => {
    const position = a.compareDocumentPosition(b);
    if (position & 4) return -1;
    if (position & 2) return 1;
    return 0;
  });
}

function findStructuredHackerNewsItems(root: ParentNode): {
  items: HTMLElement[];
  candidates: number;
} {
  if (hackerNewsPageType(location.href) === "user") {
    const items = findHackerNewsProfile(root);
    return { items, candidates: items.length };
  }
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  return { items: candidates.filter(isStoryRow), candidates: candidates.length };
}

/**
 * Semantic story rows are authoritative. The permalink fallback is limited
 * to feed surfaces: an item page's own story/comments and a profile's facts
 * table are deliberate detail contracts and must not gain sibling items.
 */
export function discoverHackernewsItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  const structured = findStructuredHackerNewsItems(root);
  const onHome = hackerNewsPageType(location.href) === "home";
  const collectFallback = () => (onHome ? findHackerNewsFallbackItems(root) : []);
  if (structured.items.length > 0) {
    return auditStructuredDiscovery(structuredItemDiscovery(structured.items), collectFallback, {
      coverage: options.coverage,
    });
  }
  if (!onHome) return structuredItemDiscovery([]);

  const fallbackItems = collectFallback();
  return discoverWithFallback(
    () => [],
    () => fallbackItems,
    { candidates: () => structured.candidates, coverage: options.coverage },
  );
}

export const hackernewsAdapter: PlatformAdapter = {
  platform: "hackernews",
  hosts: ["news.ycombinator.com", "ycombinator.com"],

  findItems(root) {
    return discoverHackernewsItems(root).items;
  },

  discoverItems(root, options) {
    return discoverHackernewsItems(root, options);
  },

  isItem(element) {
    if (hackerNewsPageType(location.href) === "user") return isHackerNewsProfile(element);
    return element instanceof HTMLElement && isStoryRow(element);
  },

  extract(element): PostDraft | null {
    return extractHackerNewsPage(element);
  },

  surface(url) {
    return surfaceOf(url.href);
  },

  describe() {
    return "Hacker News stories";
  },
};
