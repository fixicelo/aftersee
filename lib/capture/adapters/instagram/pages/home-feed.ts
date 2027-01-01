import type { PostDraft } from "../../../../types";
import type { ItemDiscoveryOptions } from "../../../adapter";
import { enrichIgVideoPoster, extractIgCard } from "../card";
import { discoverArticleOrFallbackItems } from "./grid";
import type { IgPage } from "./types";

/** instagram.home-feed — the signed-in home timeline at "/". */
export function extractHomeFeedCard(element: HTMLElement): PostDraft | null {
  return extractIgCard(element);
}

export function findHomeFeedItems(root: ParentNode): HTMLElement[] {
  return discoverHomeFeedItems(root).items;
}

export function discoverHomeFeedItems(root: ParentNode, options: ItemDiscoveryOptions = {}) {
  return discoverArticleOrFallbackItems(root, options);
}

export const instagramHomeFeedPage: IgPage = {
  id: "instagram.home-feed",
  type: "home-feed",
  surface: "home",
  matches: (pathname) => pathname === "/",
  findItems: findHomeFeedItems,
  discoverItems: discoverHomeFeedItems,
  isItem: (element) => element.matches("article"),
  extract: extractHomeFeedCard,
  enrich: enrichIgVideoPoster,
};
