import {
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import type { PostDraft, Surface } from "../../../types";
import { enrichIgVideoPoster, extractIgCard } from "./card";
import { igPageFor } from "./pages";
import { igRememberVideoPoster } from "./stats";
import { discoverIgFindItems } from "./stories";
import { igSurface } from "./surface";

export { IG_PAGES, igPageFor, igPageTypeFor } from "./pages";
export type { IgPage, IgPageType } from "./pages";

/**
 * The Instagram adapter is a dispatcher: each of the nine contract page
 * types owns a page module under ./pages (URL shape, item finder, extractor
 * and page-specific enrichment); shared card logic lives in ./card.
 *
 * Routes outside the contract (profile tabs such as /<handle>/tagged/,
 * /<handle>/reels/, /direct/inbox/, ...) keep the old generic card rule so
 * cards that used to be captured there are not dropped.
 */
export const instagramAdapter: PlatformAdapter = {
  platform: "instagram",
  hosts: ["instagram.com"],

  findItems(root) {
    return discoverInstagramItems(root).items;
  },

  discoverItems(root, options) {
    return discoverInstagramItems(root, options);
  },

  isItem(element) {
    const page = igPageFor(location.pathname);
    if (page) return page.isItem(element);
    return element.matches("article");
  },

  // Story video slides have no durable media URL: offer one locally stored
  // frame from the same <video> (additive, fail-open; see ADR 0012).
  async snapshot(element, draft) {
    const page = igPageFor(location.pathname);
    return page?.snapshot ? page.snapshot(element, draft) : null;
  },

  surface(url): Surface {
    return igSurface(url.pathname);
  },

  extract(element): PostDraft | null {
    // Soundtrack pages are shared by many reels and have no post of their own.
    if (/^\/reels?\/audio(?:\/|$)/i.test(location.pathname)) return null;
    const page = igPageFor(location.pathname);
    if (page) return page.extract(element);
    return extractIgCard(element);
  },

  async enrich(draft, element) {
    const page = igPageFor(location.pathname);
    if (page) return page.enrich ? page.enrich(draft, element) : null;
    // Unknown routes never were tile pages, so their old enrichment was the
    // video-poster embed lookup.
    return enrichIgVideoPoster(draft, element);
  },

  describe() {
    return "article + h1 caption";
  },
};

/** Diagnostic item discovery for the current Instagram route. */
export function discoverInstagramItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  const page = igPageFor(location.pathname);
  const discovery = page
    ? page.discoverItems?.(root, options) ?? structuredItemDiscovery(page.findItems(root))
    : discoverIgFindItems(root, options);
    // Every scan is an opportunity to see a video's transient thumbnail
    // before autoplay removes it; memos outlive the item until it leaves DOM.
  for (const item of discovery.items) igRememberVideoPoster(item);
  return discovery;
}

export { parseInstagramEmbedMeta } from "./explore";
export type { IgExploreMeta } from "./explore";
