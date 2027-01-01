import type { PostDraft } from "../../../../types";
import type { ItemDiscoveryOptions } from "../../../adapter";
import { postRefFromPath } from "../author";
import { enrichIgVideoPoster, extractIgCard } from "../card";
import { discoverGridItems } from "./grid";
import type { IgPage } from "./types";

/**
 * instagram.tv — IGTV permalinks (/tv/<code>/).
 *
 * Instagram retired the standalone TV surface, so these URLs redirect in
 * practice; nothing live could be checked offline. The contract row is kept
 * because canonical permalinks still parse /tv/ as a "video" post; route it
 * through the same card extractor as a post permalink.
 */
export function extractTvCard(element: HTMLElement): PostDraft | null {
  return extractIgCard(element);
}

export function findTvItems(root: ParentNode): HTMLElement[] {
  return discoverTvItems(root).items;
}

export function discoverTvItems(root: ParentNode, options: ItemDiscoveryOptions = {}) {
  return discoverGridItems(root, null, options);
}

export const instagramTvPage: IgPage = {
  id: "instagram.tv",
  type: "tv",
  surface: "post",
  matches: (pathname) => postRefFromPath(pathname)?.kind === "video",
  findItems: findTvItems,
  discoverItems: discoverTvItems,
  isItem: (element) => element.matches("article"),
  extract: extractTvCard,
  enrich: enrichIgVideoPoster,
};
