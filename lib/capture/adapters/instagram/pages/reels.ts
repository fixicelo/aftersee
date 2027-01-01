import type { PostDraft } from "../../../../types";
import { structuredItemDiscovery, type ItemDiscoveryResult } from "../../../adapter";
import type { IgPage } from "./types";

/** `/reels/`, `/reel/` and `/explore/reels/`: a shelf of suggestions, not a post. */
const REELS_SHELF_PATH = /^\/(?:explore\/)?reels?\/?$/i;

/**
 * instagram.reels — the Reels tab.
 *
 * A bare shelf has no post of its own: every card on it is a suggestion that
 * lives at its own permalink. The page is therefore a deliberate no-capture
 * surface — it is routed here so its anchors never leak into a neighbouring
 * page's extractor.
 */
export function extractReelsTabCard(_element: HTMLElement): PostDraft | null {
  return null;
}

export function findReelsTabItems(_root: ParentNode): HTMLElement[] {
  return [];
}

export function discoverReelsTabItems(_root: ParentNode): ItemDiscoveryResult {
  return structuredItemDiscovery([]);
}

export const instagramReelsPage: IgPage = {
  id: "instagram.reels",
  type: "reels",
  surface: "reels",
  matches: (pathname) => REELS_SHELF_PATH.test(pathname),
  findItems: findReelsTabItems,
  discoverItems: discoverReelsTabItems,
  // An <article> is also an item element; findItems/extract
  // above decide that a bare shelf yields no draft.
  isItem: (element) => element.matches("article"),
  extract: extractReelsTabCard,
};
