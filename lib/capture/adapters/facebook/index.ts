import {
  discoverWithFallback,
  findCardsByPermalinks,
  type ItemDiscoveryOptions,
  type ItemDiscoveryDiagnostic,
  type ItemDiscoveryResult,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink } from "../../../canonical";
import type { PostDraft, Surface } from "../../../types";
import {
  rememberFacebookOpenedFrom,
  takeFacebookOpenedFrom,
} from "../../facebook-navigation";
import { FB_STORY_PATH, fbIsStoryViewer, fbStoryCardElement, fbStorySnapshot, fbStoryViewer, fbStoryViewerOf } from "./pages/story-viewer";
import { REEL_ANCHOR, isFbPhotoPermalinkPage, isPostOpenClick, isReelWatchPage, noteReelWatchHref, outermost, reelWatchCard, splitReelCarousels } from "./reels";
import { CARD_SELECTOR, isCommentUnit, isFeedCard } from "./shared";
import { fbPageReelsHandle, fbPageReelsTileAnchors, fbPageReelsTabDraft } from "./pages/page-reels-tab";
import { fbIsProfileIntroCard, fbOutsidePermalinkDialog, fbProfileSurfacePath } from "./profile";
import { facebookCardDraft } from "./pages/card";
import { fbHomeFeedDraft } from "./pages/home-feed";
import { fbProfileTimelineDraft } from "./pages/profile-timeline";
import { fbGroupFeedDraft } from "./pages/group-feed";
import { fbSearchDraft } from "./pages/search";
import { fbSavedDraft } from "./pages/saved";
import { fbExploreDraft } from "./pages/explore";
import { fbReelWatchDraft } from "./pages/reel-watch";
import { fbWatchCard, fbWatchDraft, isFbWatchPage } from "./pages/watch";
import { fbPostPermalinkDraft } from "./pages/post-permalink";
import { fbPhotoPermalinkDraft } from "./pages/photo-permalink";
import { fbStoryViewerDraft } from "./pages/story-viewer";

export interface FacebookDiscoveryDiagnostic extends ItemDiscoveryDiagnostic {
  /** Raw semantic card markers before the canonical-root validator. */
  structuredCandidates: number;
  /** Candidates that passed the same canonical-root validator on every path. */
  acceptedStructuredCandidates: number;
  /** Roots ultimately accepted by the permalink-anchor fallback path. */
  fallbackCandidates: number;
}

export interface FacebookDiscoveryResult {
  items: HTMLElement[];
  diagnostic: FacebookDiscoveryDiagnostic;
}

/**
 * Root-first item discovery for Facebook.
 *
 * The normal path trusts the page's own card markers and filters every
 * candidate through `isFeedCard`. The fallback path climbs from post
 * permalink anchors and uses the SAME validator at every ancestor, so a
 * rejected page-wide wrapper cannot hide the real post inside it.
 *
 * When the fallback path finds a root that the normal path missed, the
 * result is still returned (capture must keep working) but is marked
 * `degraded: true` so fallback use remains visible in diagnostics.
 */
export function discoverFacebookItems(root: ParentNode, options: ItemDiscoveryOptions = {}): FacebookDiscoveryResult {
  const result = (
    items: HTMLElement[],
    strategy: ItemDiscoveryDiagnostic["strategy"],
    reasons: string[],
    counts: Partial<Pick<FacebookDiscoveryDiagnostic, "structuredCandidates" | "acceptedStructuredCandidates" | "fallbackCandidates">> = {},
  ): FacebookDiscoveryResult => ({
    items,
    diagnostic: {
      strategy,
      degraded: strategy === "fallback" && items.length > 0,
      reasons,
      structuredCandidates: counts.structuredCandidates ?? 0,
      acceptedStructuredCandidates: counts.acceptedStructuredCandidates ?? 0,
      fallbackCandidates: counts.fallbackCandidates ?? 0,
    },
  });
  const structuredOnly = (
    items: HTMLElement[],
    counts?: Partial<Pick<FacebookDiscoveryDiagnostic, "structuredCandidates" | "acceptedStructuredCandidates">>,
  ): FacebookDiscoveryResult => result(items, items.length > 0 ? "structured" : "none", [], counts);

  noteReelWatchHref();
  // Page Reels tab: the only items are the numeric reel tiles. Do not run
  // the feed/permalink heuristics there — they resurrect the Page header's
  // avatar photo link ("Example Brand <count> followers…") as a post.
  if (fbPageReelsHandle(location.pathname)) return structuredOnly(fbPageReelsTileAnchors(root));
  // A story page is a single item: its overlay. Feed cards sitting behind
  // the overlay must not be resurrected with the story's URL as their
  // permalink (that produced a second, caption-less "Photo post" record).
  if (FB_STORY_PATH.test(location.pathname)) {
    const story = fbStoryViewer(root) ??
      (root instanceof Element ? fbStoryViewerOf(root) : null);
    // Return the active card (its per-story `[data-id]` node) so a Next
    // transition's inserted node is tracked as a new item; the viewer
    // itself is still the stable extraction root.
    return structuredOnly(story ? [fbStoryCardElement(story)] : []);
  }
  if (isReelWatchPage()) {
    const card = reelWatchCard(root);
    if (card) return structuredOnly([card]);
  }
  // Watch video page: one player column + its sidebar (author/caption/stats)
  // wrapped together; the comment rows are role=article cards and never items.
  if (isFbWatchPage(location.pathname)) {
    const card = fbWatchCard(root);
    if (card) return structuredOnly([card]);
  }

  const rawCandidates = Array.from(root.querySelectorAll<HTMLElement>(CARD_SELECTOR));
  const acceptedCandidates = rawCandidates
    .filter(isFeedCard)
    .filter((card) => !fbIsProfileIntroCard(card));
  const split = splitReelCarousels(outermost(acceptedCandidates));

  // Fallback path: when the page's semantic markers are absent or have
  // drifted, climb from post permalinks. A small markup change must not mean
  // capture stops. Crucially this is also root-first: the validator runs on
  // every ancestor, not just on the outermost guess. If the broad wrapper
  // fails validation we keep climbing down to the real post instead of
  // dropping the only record on the page.
  let fallbackItems: HTMLElement[] | undefined;
  const fallback = () => {
    if (fallbackItems) return fallbackItems;
    fallbackItems = findCardsByPermalinks(root, "facebook", {
      accept: (card) => isFeedCard(card) && !isCommentUnit(card) && !fbIsProfileIntroCard(card),
    }).filter((card) => {
      // All tiles of a Reels shelf were cover-only. Do not let the permalink
      // fallback resurrect those same empty slides as derived posts.
      if (split.skipped > 0) return !card.querySelector(REEL_ANCHOR) && !card.matches(REEL_ANCHOR);
      return true;
    });
    return fallbackItems;
  };
  const discovered = discoverWithFallback(
    () => split.items,
    fallback,
    {
      candidates: () => rawCandidates.length,
      accepted: () => acceptedCandidates.length,
      coverage: options.coverage,
    },
  );
  return {
    items: discovered.items,
    diagnostic: {
      ...discovered.diagnostic,
      structuredCandidates: rawCandidates.length,
      acceptedStructuredCandidates: acceptedCandidates.length,
      fallbackCandidates: fallbackItems?.length ?? 0,
    },
  };
}

// Facebook hides the real number in a "See who reacted to this" summary row
// rendered as plain count cells: [reactions, comments, shares, ...]. The
// per-reaction aria-labels ("Like: N people") only cover one reaction type,
// so the summary total must win over statsFromVisible's label scan.
export const facebookAdapter: PlatformAdapter = {
  platform: "facebook",
  hosts: ["facebook.com"],

  findItems(root) {
    return discoverFacebookItems(root).items;
  },

  discoverItems(root, options) {
    return discoverFacebookItems(root, options);
  },

  isItem(element) {
    if (fbOutsidePermalinkDialog(element)) return false;
    if (fbPageReelsHandle(location.pathname)) {
      return (
        element.matches('a[href*="/reel/"]') &&
        /\/reel\/\d+/.test(element.getAttribute("href") ?? "")
      );
    }
    if (FB_STORY_PATH.test(location.pathname)) {
      if (fbIsStoryViewer(element)) return true;
      return (
        element instanceof HTMLElement &&
        element.hasAttribute("data-id") &&
        fbStoryViewerOf(element) !== null
      );
    }
    if (isFbWatchPage(location.pathname)) {
      return fbWatchCard(element.ownerDocument) === element;
    }
    return (
      element.matches(CARD_SELECTOR) &&
      isFeedCard(element as HTMLElement) &&
      !fbIsProfileIntroCard(element as HTMLElement)
    );
  },

  surface(url): Surface {
    const path = url.pathname;
    if (path.startsWith("/stories/")) return "post";
    if (path.includes("/groups/")) return "group";
    if (path.includes("/reel/") || path.startsWith("/watch")) return "reels";
    if (isFbWatchPage(path)) return "reels";
    if (fbPageReelsHandle(path)) return "reels";
    if (path.includes("/search/")) return "search";
    if (path.includes("/saved")) return "saved";
    if (/^\/(?:explore|hashtag)(?:\/|$)/.test(path)) return "explore";
    if (/\/(permalink|posts|photo|videos)\b/.test(path)) return "post";
    if (path === "/" || path === "/home.php") return "home";
    // Page timelines and people profiles are "profile" in the Surface union
    // (there is no "page" member): the top-level path is the handle
    // ("/examplenews/", "/exampleuser") or an alternate profile script.
    if (fbProfileSurfacePath(path)) return "profile";
    return "unknown";
  },

  extract(element): PostDraft | null {
    // On a /posts/ or /permalink/ URL the same card may still be mounted in
    // the feed behind the overlay dialog; only the dialog's cards belong to it.
    if (fbOutsidePermalinkDialog(element)) return null;

    // Every Facebook page type owns its extractor under pages/. This method
    // only picks the page extractor for the URL (and the element's shape).
    if (fbPageReelsHandle(location.pathname)) return fbPageReelsTabDraft(element);
    if (fbIsStoryViewer(element) || FB_STORY_PATH.test(location.pathname)) {
      return fbStoryViewerDraft(element);
    }
    if (isReelWatchPage()) return fbReelWatchDraft(element);

    const surface = this.surface(new URL(location.href));
    switch (surface) {
      case "home":
        return fbHomeFeedDraft(element);
      case "profile":
        return fbProfileTimelineDraft(element);
      case "group":
        return fbGroupFeedDraft(element);
      case "search":
        return fbSearchDraft(element);
      case "saved":
        return fbSavedDraft(element);
      case "explore":
        return fbExploreDraft(element);
      case "reels":
        // /watch/?v=<id> is a regular video card (not the Reels viewer).
        // Other /reel/-containing paths keep the generic feed-card extractor.
        return isFbWatchPage(location.pathname)
          ? fbWatchDraft(element)
          : facebookCardDraft(element, { surface });
      case "post":
        return isFbPhotoPermalinkPage()
          ? fbPhotoPermalinkDraft(element)
          : fbPostPermalinkDraft(element);
      default:
        return facebookCardDraft(element, { surface });
    }
  },

  onItemClick(target, draft) {
    if (draft.platform !== "facebook" || draft.idQuality !== "derived") return false;
    if (!isPostOpenClick(target)) return false;
    rememberFacebookOpenedFrom(draft.externalId);
    return true;
  },

  snapshot(element, draft) {
    return fbStorySnapshot(element, draft);
  },

  onItemActivated(draft) {
    if (draft.platform !== "facebook" || draft.idQuality !== "derived") return;
    rememberFacebookOpenedFrom(draft.externalId);
  },

  onDraftQueued(draft) {
    if (draft.platform !== "facebook" || draft.idQuality !== "canonical") return;
    // The reader explicitly opened this post from a captured derived card.
    // Only the post the URL actually navigated to may consume the hint.
    const current = parsePermalink(location.href, "facebook");
    if (current?.externalId !== draft.externalId) return;
    const openedFrom = takeFacebookOpenedFrom();
    if (openedFrom) draft.openedFrom = openedFrom;
  },

  describe() {
    return `${CARD_SELECTOR} + message container`;
  },
};
