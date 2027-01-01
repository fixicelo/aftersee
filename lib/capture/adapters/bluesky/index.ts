import {
  discoverWithFallback,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import { BLUESKY_ITEM_SELECTOR } from "./pages/card";
import { blueskyPageForUrl } from "./pages";
import { outermost } from "./shared";
import { blueskyFallbackItems, isBlueskyFallbackCard } from "./fallback";

export { isBlueskyFallbackCard } from "./fallback";
export type { BlueskyPage, BlueskyPageType } from "./pages";
export {
  BLUESKY_PAGES,
  blueskyPageForUrl,
  blueskyPageTypeForUrl,
  blueskySurfaceForUrl,
  extractBlueskyHomeItem,
  extractBlueskyPostItem,
  extractBlueskyProfileItem,
  extractBlueskySearchItem,
} from "./pages";

function blueskyStructuredCandidates(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(BLUESKY_ITEM_SELECTOR));
}

function blueskyStructuredItems(root: ParentNode): HTMLElement[] {
  return outermost(blueskyStructuredCandidates(root));
}

export function discoverBlueskyItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  return discoverWithFallback(
    () => blueskyStructuredItems(root),
    () => blueskyFallbackItems(root),
    {
      candidates: () => blueskyStructuredCandidates(root).length,
      coverage: options.coverage,
    },
  );
}

export const blueskyAdapter: PlatformAdapter = {
  platform: "bluesky",
  hosts: ["bsky.app"],

  findItems(root) {
    return discoverBlueskyItems(root).items;
  },

  discoverItems(root, options) {
    return discoverBlueskyItems(root, options);
  },

  isItem(element) {
    return element.matches(BLUESKY_ITEM_SELECTOR);
  },

  extract(element) {
    return blueskyPageForUrl(new URL(location.href)).extract(element);
  },

  surface(url) {
    return blueskyPageForUrl(url).surface;
  },

  describe() {
    return "Bluesky feeds";
  },
};
