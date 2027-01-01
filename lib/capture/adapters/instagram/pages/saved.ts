import type { PostDraft } from "../../../../types";
import type { ItemDiscoveryOptions } from "../../../adapter";
import { enrichIgTile, enrichIgVideoPoster, extractIgCard } from "../card";
import { exploreTiles, igTileGridPath } from "../explore";
import { discoverGridItems, isGridItem } from "./grid";
import type { IgPage } from "./types";

/** instagram.saved — the Saved posts surface ("/saved/" and its subpages). */
export function extractSavedTile(element: HTMLElement): PostDraft | null {
  return extractIgCard(element, {
    tile: igTileGridPath(location.pathname) && element.matches("a[href]"),
  });
}

export function findSavedItems(root: ParentNode): HTMLElement[] {
  // "/saved/" is a tile grid; deeper Saved subpages keep the card fallback.
  return discoverSavedItems(root).items;
}

export function discoverSavedItems(root: ParentNode, options: ItemDiscoveryOptions = {}) {
  return discoverGridItems(root, igTileGridPath(location.pathname) ? exploreTiles : null, options);
}

export function isSavedItem(element: Element): boolean {
  if (!igTileGridPath(location.pathname)) return element.matches("article");
  return isGridItem(element);
}

export function enrichSavedTile(draft: PostDraft, element: HTMLElement): Promise<PostDraft | null> {
  return igTileGridPath(location.pathname)
    ? enrichIgTile(draft, element)
    : enrichIgVideoPoster(draft, element);
}

export const instagramSavedPage: IgPage = {
  id: "instagram.saved",
  type: "saved",
  surface: "saved",
  matches: (pathname) => pathname.startsWith("/saved"),
  findItems: findSavedItems,
  discoverItems: discoverSavedItems,
  isItem: isSavedItem,
  extract: extractSavedTile,
  enrich: enrichSavedTile,
};
