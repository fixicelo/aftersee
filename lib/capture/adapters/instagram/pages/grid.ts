import {
  discoverWithFallback,
  findCardsByPermalinks,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
} from "../../../adapter";
import { currentPostRef, parseIgAnchor } from "../author";
import { notNested } from "../explore";
import { instagramFallbackItems, isInstagramFallbackCard } from "../fallback";

/**
 * Shared item discovery for the tile-grid pages (Explore, profile, Saved):
 * `<article>` cards when the layout renders them, otherwise bare post-anchor
 * tiles. When the page has a post code in its URL, only that post's card is
 * eligible (comments and "more posts" never win).
 */
export function findGridItems(
  root: ParentNode,
  tiles: ((root: ParentNode) => HTMLElement[]) | null,
): HTMLElement[] {
  return discoverGridItems(root, tiles).items;
}

/** Diagnostic form of the grid reader: articles/tiles are primary, permalink
 * cards are the degraded fallback path. */
export function discoverGridItems(
  root: ParentNode,
  tiles: ((root: ParentNode) => HTMLElement[]) | null,
  options: ItemDiscoveryOptions = {},
): ItemDiscoveryResult {
  let primary: { items: HTMLElement[]; candidates: number } | null = null;
  const readPrimary = () => {
    if (primary) return primary;
    const articles = notNested(Array.from(root.querySelectorAll<HTMLElement>("article")));
    const tileItems = articles.length > 0 || !tiles ? [] : tiles(root);
    primary = {
      items: articles.length > 0 ? articles : tileItems,
      candidates: articles.length + tileItems.length,
    };
    return primary;
  };
  return discoverWithFallback(
    () => readPrimary().items,
    () => {
      const current = currentPostRef();
      if (current) {
        const cards = findCardsByPermalinks(root, "instagram", {
          onlyExternalId: current.code,
          minHeight: 100,
          minText: 20,
          accept: isInstagramFallbackCard,
        });
        if (cards.length > 0) return cards.slice(0, 1);
      }
      return instagramFallbackItems(root);
    },
    { candidates: () => readPrimary().candidates, coverage: options.coverage },
  );
}

/** An `<article>` card, or a whole-tile anchor that parses as a post link. */
export function isGridItem(element: Element): boolean {
  if (element.matches("article")) return true;
  return (
    element.matches("a[href]") &&
    Boolean(element.querySelector("img, video, picture")) &&
    Boolean(parseIgAnchor(element as HTMLAnchorElement))
  );
}

/**
 * Article cards first, then the permalink-derived card fallback (home feed
 * and TV permalink pages never render bare tile anchors).
 */
export function findArticleOrFallbackItems(root: ParentNode): HTMLElement[] {
  return discoverArticleOrFallbackItems(root).items;
}

export function discoverArticleOrFallbackItems(
  root: ParentNode,
  options: ItemDiscoveryOptions = {},
): ItemDiscoveryResult {
  const articles = notNested(Array.from(root.querySelectorAll<HTMLElement>("article")));
  return discoverWithFallback(
    () => articles,
    () => instagramFallbackItems(root),
    { candidates: () => articles.length, coverage: options.coverage },
  );
}
