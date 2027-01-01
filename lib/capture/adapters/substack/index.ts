import {
  auditStructuredDiscovery,
  discoverWithFallback,
  findCardsByPermalinks,
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import { findListItems, isStrongCard, roleCardIsSingleEntity } from "./list";
import { isPostDocument, postArticle, rootTouchesArticle } from "./metadata";
import { noteDetailId } from "./post";
import {
  documentHref,
  documentOf,
  findByClassPrefix,
  hasClassPrefix,
  parseSubstackHref,
  pickText,
  surfaceOf,
} from "./pages/common";
import { SUBSTACK_PAGE_EXTRACTORS, substackPageType } from "./pages";

const SUBSTACK_CHROME_SELECTOR = [
  "html",
  "body",
  "main",
  "[role='main']",
  "#main",
  "[role='feed']",
  "[role='list']",
  "form",
].join(", ");

const SUBSTACK_CHROME_PREFIXES = [
  "feed",
  "feed-list",
  "feedlist",
  "reader-feed",
  "reader2-feed",
  "feed-container",
  "mosaic",
  "search-results",
  "searchresults",
  "post-list",
  "archive-list",
  "profile-feed",
  "story-list",
];

const SUBSTACK_RECOMMENDATION_PREFIXES = [
  "related",
  "recommendation",
  "recommendations",
  "recommended",
  "feeditem-related",
  "feed-item-related",
];

const SUBSTACK_COMMENT_PREFIXES = [
  "comment",
  "comments",
  "comment-item",
  "commentitem",
  "comment-list",
  "commentlist",
  "comment-body",
  "commentbody",
  "comment-content",
  "comments-container",
];

function isSubstackCommentChrome(element: HTMLElement): boolean {
  let current: Element | null = element;
  while (current && current.tagName !== "BODY") {
    if (
      hasClassPrefix(current, SUBSTACK_COMMENT_PREFIXES) ||
      /comment/i.test(current.getAttribute("data-testid") ?? "")
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function isSubstackChrome(element: HTMLElement, recursive = true): boolean {
  if (
    element.matches(SUBSTACK_CHROME_SELECTOR) ||
    hasClassPrefix(element, [...SUBSTACK_CHROME_PREFIXES, ...SUBSTACK_RECOMMENDATION_PREFIXES]) ||
    isSubstackCommentChrome(element)
  ) {
    return true;
  }
  if (!recursive) return false;
  return Boolean(
    element.closest(
      "header, nav, footer, aside, [role='navigation'], [role='complementary'], [role='banner'], [role='contentinfo']",
    ),
  );
}

/** Recommendation modules are often plain wrapper divs around otherwise
 * card-shaped notes; reject them even when the wrapper itself is not the
 * candidate. */
function hasSubstackRecommendationAncestor(element: HTMLElement): boolean {
  let current: Element | null = element.parentElement;
  while (current && current.tagName !== "BODY") {
    if (hasClassPrefix(current, SUBSTACK_RECOMMENDATION_PREFIXES)) return true;
    current = current.parentElement;
  }
  return false;
}

function hasSubstackCardContent(element: HTMLElement): boolean {
  const mirror = findByClassPrefix(element, ["prosemirror", "feedprosemirror", "richtextbody"]);
  if (mirror && pickText(mirror).length > 0) return true;
  const heading = element.querySelector("h1, h2, h3, h4");
  if (heading && pickText(heading).length > 0) return true;
  const titleOrExcerpt = findByClassPrefix(element, [
    "post-title",
    "reader2-post-title",
    "previewcard-title",
    "title",
    "notetext",
    "note-text",
    "excerpt",
    "subtitle",
    "description",
  ]);
  return Boolean(titleOrExcerpt && pickText(titleOrExcerpt).length > 0);
}

/**
 * Permalink fallback card validation. Related/recommended notes, comment
 * cards, page chrome and a multi-post wrapper are rejected. A Note's attached
 * article may add a second permalink, so role cards keep the same
 * data-entity-key ownership requirement the semantic list extractor uses.
 */
function isSubstackFallbackCard(element: HTMLElement, doc: Document): boolean {
  if (isSubstackChrome(element) || hasSubstackRecommendationAncestor(element)) return false;
  if (element.tagName === "A") {
    return (
      hasSubstackCardContent(element) &&
      parseSubstackHref(element.getAttribute("href"), doc) !== null
    );
  }
  if (element.matches('[role="article"]') && !roleCardIsSingleEntity(element, doc)) return false;
  if (!element.matches("article, li, div, section")) return false;
  if (!isStrongCard(element) && !hasSubstackCardContent(element)) return false;
  return hasSubstackCardContent(element);
}

function itemPermalinkLinks(item: HTMLElement): HTMLAnchorElement[] {
  const links = Array.from(item.querySelectorAll<HTMLAnchorElement>("a[href]"));
  if (item.matches("a[href]")) links.unshift(item as HTMLAnchorElement);
  return links;
}

function itemHasExternalId(item: HTMLElement, doc: Document, externalId: string): boolean {
  return itemPermalinkLinks(item).some(
    (anchor) => parseSubstackHref(anchor.getAttribute("href"), doc)?.externalId === externalId,
  );
}

function findSubstackFallbackItems(root: ParentNode, doc: Document, noteId: string | null): HTMLElement[] {
  const accept = (element: HTMLElement) => isSubstackFallbackCard(element, doc);
  const climbed = findCardsByPermalinks(root, "substack", {
    minHeight: 0,
    minText: 20,
    useTextContent: true,
    ...(noteId ? { onlyExternalId: noteId } : {}),
    accept,
  });
  // A reader tile is an anchor that wraps the entire card. The shared climb
  // starts at the anchor's parent, so test those card-anchors themselves too.
  const anchors: HTMLAnchorElement[] = [];
  if (root instanceof Element && root.tagName === "A") anchors.push(root as HTMLAnchorElement);
  anchors.push(...Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]")));
  const anchorCards: HTMLElement[] = anchors.filter((anchor) => {
    if (!accept(anchor)) return false;
    const info = parseSubstackHref(anchor.getAttribute("href"), doc);
    return Boolean(info && (!noteId || info.externalId === noteId));
  });
  const cards: HTMLElement[] = [
    ...anchorCards,
    ...climbed.filter((card) => !anchorCards.some((anchor) => anchor !== card && card.contains(anchor))),
  ];
  const unique = Array.from(new Set(cards)).filter(
    (card) => !cards.some((other) => other !== card && other.contains(card) && !anchorCards.includes(card)),
  );
  return unique.sort((a, b) => {
    const position = a.compareDocumentPosition(b);
    if (position & 4) return -1;
    if (position & 2) return 1;
    return 0;
  });
}

function findStructuredSubstackItems(root: ParentNode, doc: Document): {
  items: HTMLElement[];
  allowFallback: boolean;
  noteId: string | null;
} {
  const article = postArticle(doc);
  if (article && isPostDocument(doc, article)) {
    return { items: rootTouchesArticle(root, article) ? [article] : [], allowFallback: false, noteId: null };
  }
  const noteId = noteDetailId(doc);
  if (noteId) {
    return {
      items: semanticSubstackItems(root, doc)
        .filter((item) => itemHasExternalId(item, doc, noteId))
        .slice(0, 1),
      allowFallback: true,
      noteId,
    };
  }
  return {
    items: semanticSubstackItems(root, doc),
    // A post detail page whose article root was mutated must not let its body
    // recommendations become feed items.
    allowFallback: substackPageType(documentHref(doc)) !== "post",
    noteId: null,
  };
}

function semanticSubstackItems(root: ParentNode, doc: Document): HTMLElement[] {
  return findListItems(root, doc, { semanticOnly: true }).filter(
    (item) => !isSubstackChrome(item) && !hasSubstackRecommendationAncestor(item),
  );
}

/**
 * Semantic list extraction is authoritative. Only when it is empty, and only
 * on home/search surfaces or a Note detail scoped to its own note id, may the
 * permalink fallback rescue unlocked cards. Post detail pages (and a Note's
 * related cards) are never opened to the general fallback.
 */
export function discoverSubstackItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  const doc = documentOf(root);
  const structured = findStructuredSubstackItems(root, doc);
  const fallback = () => {
    if (!structured.allowFallback) return [];
    const fallback = findSubstackFallbackItems(root, doc, structured.noteId).map((item) => item);
    return structured.noteId
      ? fallback.filter((item) => itemHasExternalId(item, doc, structured.noteId!)).slice(0, 1)
      : fallback;
  };
  if (structured.items.length > 0) {
    return auditStructuredDiscovery(structuredItemDiscovery(structured.items), fallback, {
      coverage: options.coverage,
    });
  }
  if (!structured.allowFallback) return structuredItemDiscovery([]);

  return discoverWithFallback(
    () => [],
    fallback,
    { candidates: () => 0, accepted: () => fallback().length, coverage: options.coverage },
  );
}

/* ------------------------------------------------------------------ *
 * Adapter
 * ------------------------------------------------------------------ */

export const substackAdapter: PlatformAdapter = {
  platform: "substack",
  hosts: ["substack.com"],

  findItems(root) {
    return discoverSubstackItems(root).items;
  },

  discoverItems(root, options) {
    return discoverSubstackItems(root, options);
  },

  isItem() {
    return false;
  },

  extract(element) {
    const doc = element.ownerDocument ?? document;
    const pageType = substackPageType(documentHref(doc));
    return SUBSTACK_PAGE_EXTRACTORS[pageType](element);
  },

  surface(url) {
    return surfaceOf(url.href);
  },

  describe() {
    return "Substack posts and Notes";
  },
};
