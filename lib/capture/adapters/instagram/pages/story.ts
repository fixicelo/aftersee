import type { PostDraft } from "../../../../types";
import { structuredItemDiscovery, type ItemDiscoveryResult } from "../../../adapter";
import { igStoryDraft, igStorySlide, igStoryVideoSnapshot } from "../stories";
import type { IgPage } from "./types";

/** Any story route, so a story URL without an id is still a story page. */
const STORY_PATH = /^\/stories(?:\/|$)/i;
/** A story viewer URL: /stories/<user>/<numeric-id>/. */
const STORY_PAGE = /^\/stories\/[^/]+\/\d+\/?$/i;

/** instagram.story — the full-screen story viewer with one active slide. */
export function extractStorySlide(element: HTMLElement): PostDraft | null {
  if (!STORY_PAGE.test(location.pathname)) return null;
  const slide = igStorySlide(element);
  return slide ? igStoryDraft(slide) : null;
}

export function findStoryItems(root: ParentNode): HTMLElement[] {
  return discoverStoryItems(root).items;
}

export function discoverStoryItems(root: ParentNode): ItemDiscoveryResult {
  if (!STORY_PAGE.test(location.pathname)) return structuredItemDiscovery([]);
  const slide = igStorySlide(root);
  return structuredItemDiscovery(slide ? [slide] : []);
}

export function isStorySlide(element: Element): boolean {
  return STORY_PAGE.test(location.pathname) && igStorySlide(element) === element;
}

export const instagramStoryPage: IgPage = {
  id: "instagram.story",
  type: "story",
  surface: "post",
  matches: (pathname) => STORY_PATH.test(pathname),
  findItems: findStoryItems,
  discoverItems: discoverStoryItems,
  isItem: isStorySlide,
  extract: extractStorySlide,
  snapshot: igStoryVideoSnapshot,
};
