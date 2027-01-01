import type { PostDraft } from "../../../../types";
import type { ItemDiscoveryOptions } from "../../../adapter";
import { postRefFromPath } from "../author";
import { enrichIgVideoPoster, extractIgCard } from "../card";
import { discoverGridItems } from "./grid";
import type { IgPage } from "./types";

/** instagram.post — /p/<code>/ (also /<user>/p/<code>/ and comment permalinks). */
export function extractPostCard(element: HTMLElement): PostDraft | null {
  return extractIgCard(element);
}

export function findPostItems(root: ParentNode): HTMLElement[] {
  // No tile step here: a /p/ page is not a grid path, so old igFindItems went
  // articles → same-shortcode fallback cards → generic cards.
  return discoverPostItems(root).items;
}

export function discoverPostItems(root: ParentNode, options: ItemDiscoveryOptions = {}) {
  return discoverGridItems(root, null, options);
}

export const instagramPostPage: IgPage = {
  id: "instagram.post",
  type: "post",
  surface: "post",
  matches: (pathname) => postRefFromPath(pathname)?.kind === "post",
  findItems: findPostItems,
  discoverItems: discoverPostItems,
  isItem: (element) => element.matches("article"),
  extract: extractPostCard,
  enrich: enrichIgVideoPoster,
};
