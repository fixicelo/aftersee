import type { PostDraft } from "../../../../types";
import type { ItemDiscoveryOptions } from "../../../adapter";
import { enrichIgTile, extractIgCard } from "../card";
import { exploreTiles } from "../explore";
import { discoverGridItems, isGridItem } from "./grid";
import type { IgPage } from "./types";

const EXPLORE_PATH = /^\/explore(?:\/|$)/i;

/** instagram.explore — the Explore grid (and its hashtag pages). */
export function extractExploreTile(element: HTMLElement): PostDraft | null {
  // The whole-tile anchor is the post link; its icon badge text is not a caption.
  return extractIgCard(element, { tile: element.matches("a[href]") });
}

export function findExploreItems(root: ParentNode): HTMLElement[] {
  return discoverExploreItems(root).items;
}

export function discoverExploreItems(root: ParentNode, options: ItemDiscoveryOptions = {}) {
  return discoverGridItems(root, exploreTiles, options);
}

export function enrichExploreTile(draft: PostDraft, element: HTMLElement): Promise<PostDraft | null> {
  return enrichIgTile(draft, element);
}

export const instagramExplorePage: IgPage = {
  id: "instagram.explore",
  type: "explore",
  surface: "explore",
  matches: (pathname) => EXPLORE_PATH.test(pathname),
  findItems: findExploreItems,
  discoverItems: discoverExploreItems,
  isItem: isGridItem,
  extract: extractExploreTile,
  enrich: enrichExploreTile,
};
