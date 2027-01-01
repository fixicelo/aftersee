import type { PostDraft } from "../../../../types";
import { structuredItemDiscovery, type ItemDiscoveryResult } from "../../../adapter";
import { enrichIgVideoPoster, extractIgCard } from "../card";
import { reelWatchContainer } from "../stats";
import type { IgPage } from "./types";

/** /reel/<code>/ or /reels/<code>/, with an optional username prefix. */
const WATCH_PATH = /^\/(?:(?:[^/]+)\/)?reels?\/([A-Za-z0-9_-]+)\/?$/i;
/** /reels/audio/<id>/ is an audio page, not a reel. */
const AUDIO_PATH = /^\/reels?\/audio(?:\/|$)/i;

/** instagram.reel-permalink — the Reels watch view for one clip. */
export function extractReelPermalinkCard(element: HTMLElement): PostDraft | null {
  return extractIgCard(element);
}

export function findReelPermalinkItems(root: ParentNode): HTMLElement[] {
  return discoverReelPermalinkItems(root).items;
}

export function discoverReelPermalinkItems(root: ParentNode): ItemDiscoveryResult {
  const container = reelWatchContainer(root);
  return structuredItemDiscovery(container ? [container] : []);
}

export const instagramReelPermalinkPage: IgPage = {
  id: "instagram.reel-permalink",
  type: "reel-permalink",
  surface: "reels",
  matches: (pathname) => WATCH_PATH.test(pathname) && !AUDIO_PATH.test(pathname),
  findItems: findReelPermalinkItems,
  discoverItems: discoverReelPermalinkItems,
  isItem: (element) => element.matches("article"),
  extract: extractReelPermalinkCard,
  enrich: enrichIgVideoPoster,
};
