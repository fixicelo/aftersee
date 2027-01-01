import { derivedExternalId, parsePermalink, type Permalink } from "../canonical";
import { detectAdSignals, deriveForum } from "./flags";
import { stripTruncation } from "../text";
import { MAX_LABEL_LENGTH, MAX_QUOTED_TEXT, MAX_TEXT_LENGTH } from "../validate";
import { extractMedia, extractMediaScoped } from "../media";
import { collectText, normalizeWhitespace, parseRelativeTime } from "../text";
import {
  ACTION_LABELS,
  AD_LABELS,
  AUTH_CHROME_LABELS,
  AVATAR_ALT_WORDS,
  LESS_LABELS,
  MORE_LABELS,
  REPLY_LABELS,
  TRANSLATION_LABELS,
  escapeRegExp,
} from "../ui-vocab";
import type {
  Author,
  LinkPreview,
  MediaRef,
  PollOption,
  PostSubtype,
  Platform,
  PostContext,
  PostDraft,
  PostKind,
  PostStats,
  QuotedRef,
  Surface,
} from "../types";

export interface ExtractionInput {
  platform: Platform;
  element: HTMLElement;
  permalink: Permalink | null;
  author: Author;
  text: string;
  media: MediaRef[];
  context: PostContext;
  postedAt?: number | null;
  postedLabel?: string | null;
  stats?: PostStats | null;
  quoted?: QuotedRef | null;
  /** Opened conversation status id when this draft is a reply in that view. */
  replyToId?: string;
  /** Handle(s) of the post this reply answered. */
  replyTo?: string[];
  /** Snapshot of the immediate post this reply answered, when known. */
  replyToPost?: QuotedRef | null;
  /** Explicit post kind when the DOM tells us more than the media array does
   * (a video with only a poster/thumbnail image, for example). */
  kind?: PostKind;
  /** Where a link post goes, when the post itself lives on the platform. */
  outboundUrl?: string | null;
  /** Ad signals a platform adapter derived from DOM the shared heuristics do
   * not cover (merged with `detectAdSignals`). */
  adSignals?: string[];
  /** BCP-47 language tag the post text declares (e.g. `div[lang]` / `<html lang>`). */
  lang?: string;
  /** Longer description or subtitle the card only teases. */
  description?: string;
  /** Video / audio length in seconds, when the DOM exposes it. */
  durationSec?: number;
  /** True when the page labels the post as edited. */
  edited?: boolean;
  /** Language label when the stored text is a translation, e.g. "Chinese". */
  translatedFrom?: string;
  /** Original-language text when `text` is a translation. */
  sourceText?: string;
  /** Platform topic labels (e.g. Threads topic tags). */
  topics?: string[];
  /** Posting client label, e.g. "来自 iPhone客户端". */
  source?: string;
  /** Audio attribution shown on a reel, e.g. "handle • Original audio". */
  audio?: string;
  /** Co-author handles when the platform names collaborators. */
  coauthors?: string[];
  /** Audience / privacy label, e.g. "Public". */
  audience?: string;
  /** Region / IP attribution the page showed, e.g. XHS "Region". */
  location?: string;
  /** Title / description / site name / image of a rendered link card. */
  linkPreview?: LinkPreview;
  /** Platform subtype (HN Ask/Show/Launch/Poll/job). */
  subtype?: PostSubtype;
  /** Poll choices with the score the page showed. */
  pollOptions?: PollOption[];
  /** Title of an X Article preview card. */
  articleTitle?: string;
  /** Reddit post flair text. */
  flair?: string;
  /** Reddit mature-content flag. */
  nsfw?: boolean;
  /** Reddit spoiler flag. */
  spoiler?: boolean;
  /** The article is behind a paywall (Substack `isAccessibleForFree: false`). */
  paywalled?: boolean;
  capturedAt?: number;
}

/**
 * How item discovery reached its result.
 *
 * `structured` is the normal path: the page advertises its cards (or a
 * surface-specific extractor owns the page). `fallback` means every strong
 * marker missed and the permalink-anchor heuristic rescued the cards. That
 * rescue keeps capture working, but it is a diagnostic event: the page shape
 * changed or an adapter selector needs updating. Ordinary pages should return
 * `degraded === false` so a silent slide into fallback is noticed before it
 * becomes capture loss.
 */
export type ItemDiscoveryStrategy = "structured" | "mixed" | "fallback" | "none";

export interface ItemDiscoveryDiagnostic {
  strategy: ItemDiscoveryStrategy;
  /** True when items were found only by a fallback path. */
  degraded: boolean;
  /** Stable machine-readable diagnostic codes. */
  reasons: string[];
  /** Present only for an explicit coverage check (normal scans pay nothing). */
  coverage?: ItemDiscoveryCoverage;
}

export interface ItemDiscoveryResult {
  items: HTMLElement[];
  diagnostic: ItemDiscoveryDiagnostic;
}

export interface ItemDiscoveryOptions {
  /**
   * Also run the fallback path when structured discovery already found
   * cards. Use this from diagnostics/self-tests, never on every capture scan:
   * it is the one mode that pays for both paths and reports partial coverage.
   */
  coverage?: boolean;
}

/**
 * How much of the fallback-visible card set the structured path covered.
 * A partial check adds only uncovered fallback cards to the returned set
 * (never merging nested duplicates); normal discovery never pays for this.
 */
export interface ItemDiscoveryCoverage {
  status: "complete" | "partial";
  structured: number;
  fallback: number;
  uncovered: number;
}

/** Build the shared structured-path result (including intentionally empty surfaces). */
export function structuredItemDiscovery(items: HTMLElement[], reasons: string[] = []): ItemDiscoveryResult {
  return {
    items,
    diagnostic: {
      strategy: items.length > 0 ? "structured" : "none",
      degraded: false,
      reasons,
    },
  };
}

/** Build the result for items rescued only through the fallback path. */
export function fallbackItemDiscovery(
  items: HTMLElement[],
  reasons: string[],
): ItemDiscoveryResult {
  return {
    items,
    diagnostic: {
      strategy: items.length > 0 ? "fallback" : "none",
      degraded: items.length > 0,
      reasons,
    },
  };
}

/**
 * Run an adapter's normal extraction and, only when it found nothing, its
 * permalink-anchor fallback path. The fallback result is returned
 * with `degraded: true`; ordinary pages should never need it.
 */
export function discoverWithFallback(
  structured: () => HTMLElement[],
  fallback: () => HTMLElement[],
  options: {
    /** Counts are lazy so the normal structured path never pays for diagnostics. */
    candidates?: number | (() => number);
    accepted?: number | (() => number);
  } & ItemDiscoveryOptions = {},
): ItemDiscoveryResult {
  const structuredItems = structured();
  if (structuredItems.length > 0) {
    return auditStructuredDiscovery(structuredItemDiscovery(structuredItems), fallback, options);
  }
  const fallbackItems = fallback();
  const count = (value: number | (() => number) | undefined): number | undefined =>
    typeof value === "function" ? value() : value;
  const candidates = count(options.candidates);
  const accepted = count(options.accepted) ?? 0;
  const reasons =
    candidates !== undefined && candidates === 0
      ? ["structured-candidates-missing"]
      : candidates !== undefined && candidates > 0 && accepted === 0
        ? ["structured-candidates-rejected"]
        : ["structured-candidates-unusable"];
  const result = fallbackItemDiscovery(fallbackItems, reasons);
  if (options.coverage) {
    result.diagnostic.coverage = {
      status: "complete",
      structured: 0,
      fallback: fallbackItems.length,
      uncovered: 0,
    };
  }
  return result;
}

function sameCard(a: HTMLElement, b: HTMLElement): boolean {
  return a === b || a.contains(b) || b.contains(a);
}

/**
 * Compare a successful structured result with fallback discovery without
 * changing which cards it returns. Extra fallback cards mark the
 * diagnostic degraded with `structured-coverage-partial`; the fallback is not
 * run at all unless the caller explicitly asked for `coverage`.
 */
export function auditStructuredDiscovery(
  primary: ItemDiscoveryResult,
  collectFallback: () => HTMLElement[],
  options: ItemDiscoveryOptions = {},
): ItemDiscoveryResult {
  if (!options.coverage || primary.items.length === 0) return primary;
  const fallbackCards = collectFallback();
  const uncoveredItems = fallbackCards.filter(
    (candidate) => !primary.items.some((item) => sameCard(item, candidate)),
  );
  const uncovered = uncoveredItems.length;
  const coverage: ItemDiscoveryCoverage = {
    status: uncovered > 0 ? "partial" : "complete",
    structured: primary.items.length,
    fallback: fallbackCards.length,
    uncovered,
  };
  if (uncovered === 0) {
    return {
      items: primary.items,
      diagnostic: { ...primary.diagnostic, coverage },
    };
  }
  const merged = [...primary.items, ...uncoveredItems].sort((a, b) => {
    if (a === b) return 0;
    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
  return {
    items: merged,
    diagnostic: {
      ...primary.diagnostic,
      strategy: "mixed",
      degraded: true,
      reasons: [...primary.diagnostic.reasons, "structured-coverage-partial"],
      coverage,
    },
  };
}

export interface PlatformAdapter {
  platform: Platform;
  /** Host suffixes the content script is registered for. */
  hosts: string[];
  findItems(root: ParentNode): HTMLElement[];
  /**
   * Optional diagnostic view of item discovery. `findItems` remains the
   * source of truth for the engine; adapters that can distinguish their
   * primary path from a fallback expose both here so tests can
   * fail on degraded discovery instead of silently accepting a lucky rescue.
   */
  discoverItems?(root: ParentNode, options?: ItemDiscoveryOptions): ItemDiscoveryResult;
  isItem(element: Element): boolean;
  /**
   * Optional pre-capture hook for expandable content (e.g. X's "Show more").
   * Return true when a click changed the card so the engine re-reads it after
   * its settle delay. Called only from capture(), never from read-only tests.
   */
  prepare?(element: HTMLElement): boolean | void;
  extract(element: HTMLElement): PostDraft | null;
  surface(url: URL): Surface;
  /**
   * Optional slow path: called once after a draft has been queued. Adapters
   * that can fetch a same-origin page for extra fields (Instagram's Explore
   * tiles have no caption in the DOM) return an enriched draft to upsert, or
   * null when there is nothing more to learn. Must never block capture.
   */
  enrich?(draft: PostDraft, element: HTMLElement): Promise<PostDraft | null> | PostDraft | null;
  /**
   * Optional late pass that may attach locally stored media snapshots (e.g. a
   * captured video frame) when no durable remote media URL exists. Called once
   * per element after enrichment; failures are ignored and never block capture.
   */
  snapshot?(element: HTMLElement, draft: PostDraft): Promise<PostDraft | null> | PostDraft | null;
  /**
   * Optional: true when the element is a reply inside an opened conversation
   * view (not the focal post). Such items are captured as soon as they are on
   * screen instead of waiting for the dwell timeout, so a thread's replies
   * are captured together rather than a dwell-selected subset.
   */
  isReply?(element: HTMLElement): boolean;
  /**
   * Optional: called when the reader clicks a control inside an already
   * captured item. Adapters can remember a navigation intent (for example
   * "this derived Facebook feed card is being opened") so the detail capture
   * can reconcile with the exact record the reader came from.
   */
  onItemClick?(target: Element, draft: PostDraft): boolean | void;
  /**
   * Optional follow-up for the card that was just clicked: if its derived id
   * changes while the navigation is in flight (caption/media growing), the
   * adapter can keep the pending navigation hint pointing at the new id.
   */
  onItemActivated?(draft: PostDraft): void;
  /**
   * Optional: called when a draft is actually accepted into the capture
   * queue. Unlike `extract`, this never runs for retry/probe reads, so a
   * one-shot navigation hint must be claimed here or it can be lost before
   * the real capture is sent.
   */
  onDraftQueued?(draft: PostDraft): void;
  /** Optional, used by the debug HUD. */
  describe?(): string;
}

export function sourceContext(surface: Surface, sourceName?: string, sourceUrl?: string): PostContext {
  return { surface, sourceName, sourceUrl };
}

import { safeHttpUrl } from "../url";

export { safeHttpUrl };

/**
 * A query- or fragment-only href (`?__cft__[0]=…`) resolves to the *current
 * page*. When Facebook opens a post dialog it pushStates the dialog's URL, and
 * every feed card's tracking link then resolves to that post: `parsePermalink(anchor.href)`
 * accepts it for all of them and each card gets the dialog's permalink (the
 * <YYYY-MM-DD> "mixed post" record). Only an href that names a path can be a
 * permalink.
 */
function anchorNamesPath(anchor: HTMLAnchorElement): boolean {
  const raw = (anchor.getAttribute("href") ?? "").trim();
  return raw.length > 0 && !raw.startsWith("?") && !raw.startsWith("#");
}

/**
 * Fallback item discovery for feeds that stop marking posts semantically.
 * For every permalink anchor, climb until the ancestry would contain a second
 * distinct post; the last element with exactly one post is the card.
 */
export function findCardsByPermalinks(
  root: ParentNode,
  platform: Platform,
  limits: {
    minHeight?: number;
    minText?: number;
    onlyExternalId?: string;
    /** Measure textContent instead of rendered innerText (hidden/overlaid feeds). */
    useTextContent?: boolean;
    /**
     * Optional root-first validation. Every ancestor is still walked (so a
     * rejected broad wrapper does not hide a valid inner post), but only
     * accepted elements can become `best`. The caller owns what counts as a
     * canonical post root.
     */
    accept?: (element: HTMLElement) => boolean;
  } = {},
): HTMLElement[] {
  const minHeight = limits.minHeight ?? 80;
  const minText = limits.minText ?? 40;
  const cards: HTMLElement[] = [];
  // Several permalinks belong to one card and ancestor checks revisit the same
  // links/wrappers for every one of them. Cache only for this DOM snapshot.
  const parsedAnchors = new WeakMap<Element, Permalink | null>();
  const accepted = new WeakMap<Element, boolean>();
  const anchorPermalink = (anchor: HTMLAnchorElement): Permalink | null => {
    const cached = parsedAnchors.get(anchor);
    if (cached !== undefined) return cached;
    const parsed = anchorNamesPath(anchor) ? parsePermalink(anchor.href, platform) : null;
    parsedAnchors.set(anchor, parsed);
    return parsed;
  };
  const accepts = (element: HTMLElement): boolean => {
    if (!limits.accept) return true;
    const cached = accepted.get(element);
    if (cached !== undefined) return cached;
    const result = limits.accept(element);
    accepted.set(element, result);
    return result;
  };

  for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (!anchorNamesPath(anchor)) continue;
    const parsedAnchor = anchorPermalink(anchor);
    if (!parsedAnchor) continue;
    if (limits.onlyExternalId && parsedAnchor.externalId !== limits.onlyExternalId) continue;

    let element: HTMLElement | null = anchor.parentElement;
    let best: HTMLElement | null = null;

    for (let depth = 0; element && depth < 16; depth++) {
      if (element === document.body || element === document.documentElement) break;

      const ids = new Set<string>();
      for (const link of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
        if (!anchorNamesPath(link)) continue;
        const parsed = anchorPermalink(link);
        if (parsed) ids.add(parsed.externalId);
        if (ids.size > 1) break;
      }
      if (ids.size > 1) break;

      const text = limits.useTextContent
        ? (element.textContent || "").trim()
        : (element.innerText || "").trim();
      const height = element.getBoundingClientRect?.().height ?? 0;
      if (
        text.length >= minText &&
        height >= minHeight &&
        accepts(element)
      ) {
        best = element;
      }
      element = element.parentElement;
    }

    if (best && !cards.some((card) => card.contains(best) || best!.contains(card))) cards.push(best);
  }

  // On post pages several anchors (caption, comments, author link) resolve to
  // the same post; keep only the outermost card so comments never win.
  return cards.filter((card) => !cards.some((other) => other !== card && other.contains(card)));
}

/**
 * Pick the permalink that belongs to this exact post container. Anchors inside
 * nested cards (a shared post inside a post) must not win.
 */
export function pickPermalink(
  element: HTMLElement,
  platform: Platform,
  options: { preferHeader?: boolean } = {},
): { anchor: HTMLAnchorElement; info: Permalink } | null {
  const anchors = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(anchorNamesPath);
  let best: { anchor: HTMLAnchorElement; info: Permalink; score: number } | null = null;

  for (const anchor of anchors) {
    const owner = anchor.closest('[role="article"], article');
    // A nested article (a shared post inside a post, or a comment) owns this
    // anchor; it must not become the permalink of the outer card. Only a
    // descendant owner counts: sites may wrap cards in presentational
    // <article> elements (Reddit does), and the card itself may be inside one.
    if (owner && owner !== element && element.contains(owner)) continue;
    // Quote wrappers are link blocks on some surfaces (X's current-year markup), not
    // <article> elements: a status anchor inside one points at the quoted post.
    if (platform === "x") {
      const holder = anchor.closest<HTMLElement>(
        '[data-testid="quoteTweet"], blockquote, [data-slot="embedded-tweet-frame"], div[role="link"], div[role="button"]',
      );
      if (holder && holder !== element && element.contains(holder)) continue;
      const rawPath = hrefPathOf(anchor.href);
      if (/\/analytics\/?$/.test(rawPath) || /^\/i\//.test(rawPath)) continue;
    }
    const info = parsePermalink(anchor.href, platform);
    if (!info) continue;

    let score = 1;
    if (info.kind === "reel" || info.kind === "video") score += 3;
    if (info.kind === "post" || info.kind === "thread") score += 2;
    // A story ring inside a feed card also links to /stories/…; the card's own
    // permalink (post / photo) must win over that incidental link.
    if (info.kind === "story") score -= 2;
    if (info.canonicalUrl.includes("/share/")) score -= 1;
    if (platform === "x") {
      // The timestamp anchor (the one wrapping <time>, or whose text is the
      // date/relative label) is the card's own canonical status link. Photo,
      // video and analytics links carry the same id but are not the permalink.
      if (anchor.querySelector("time")) score += 6;
      const label = (anchor.textContent ?? "").replace(/\s+/g, " ").trim();
      if (/^\d+\s*(?:s|m|h|d|w|y)$/i.test(label) || /\b\d{1,2}:\d{2}\b/.test(label)) score += 4;
    }
    if (options.preferHeader) {
      const rect = anchor.getBoundingClientRect?.();
      if (rect && rect.top < 160) score += 2;
    }
    if (!best || score > best.score) best = { anchor, info, score };
  }

  return best ? { anchor: best.anchor, info: best.info } : null;
}

/** Pathname of an href without throwing on relative/malformed values. */
function hrefPathOf(href: string): string {
  try {
    return new URL(href, "https://x.com").pathname;
  } catch {
    return "";
  }
}

const DEFAULT_AVATAR_URL = /default_profile_images|default_profile|default-avatar|default_avatar|avatar_default/i;

/** Only absolute http(s) URLs that are not the platform's generic placeholder. */
export function usableAvatarUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  if (DEFAULT_AVATAR_URL.test(raw)) return undefined;
  return safeHttpUrl(raw);
}

/**
 * The card author's avatar when it lives outside the name anchor (X current-year and
 * Threads put the avatar in its own profile link / container). Quotes and
 * reply previews contribute their own avatars, so candidates are restricted to
 * the author's handle or to the card's own avatar container.
 */
export function authorAvatar(
  element: HTMLElement,
  platform: Platform,
  author: { handle?: string; name?: string },
): string | undefined {
  const handle = (author.handle ?? "").replace(/^@/, "").trim().toLowerCase();
  const srcOf = (image: HTMLImageElement): string =>
    image.currentSrc || image.src || image.getAttribute("src") || "";

  if (platform === "x") {
    const quoteSelector =
      '[data-testid="quoteTweet"], blockquote, [data-slot="embedded-tweet-frame"], div[role="link"], div[role="button"]';
    const owned = (image: HTMLImageElement): boolean => {
      if (image.closest("[data-aftersee-ignore]")) return false;
      const owner = image.closest("article");
      if (owner && owner !== element && element.contains(owner)) return false;
      const holder = image.closest<HTMLElement>(quoteSelector);
      return !holder || holder === element || !element.contains(holder);
    };
    const images = Array.from(element.querySelectorAll<HTMLImageElement>("img")).filter(owned);
    if (handle) {
      const byAlt = images.find((image) => {
        const alt = (image.getAttribute("alt") ?? "").trim().toLowerCase();
        return alt === `@${handle}` || alt === handle;
      });
      if (byAlt) return usableAvatarUrl(srcOf(byAlt));
      const byProfileLink = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]")).find((anchor) => {
        if (isHiddenNodeLike(anchor)) return false;
        const owner = anchor.closest("article");
        if (owner && owner !== element && element.contains(owner)) return false;
        const holder = anchor.closest<HTMLElement>(quoteSelector);
        if (holder && holder !== element && element.contains(holder)) return false;
        const path = hrefPathOf(anchor.href).replace(/\/+$/, "").toLowerCase();
        return path === `/${handle}` && Boolean(anchor.querySelector("img"));
      });
      if (byProfileLink) return usableAvatarUrl(srcOf(byProfileLink.querySelector("img")!));
    }
    const avatarContainer = images.find((image) =>
      Boolean(image.closest('[data-post-avatar="true"], [data-testid^="UserAvatar-Container-"]')),
    );
    if (avatarContainer) return usableAvatarUrl(srcOf(avatarContainer));
    const profileImage = images.find((image) => /\/profile_images\//.test(srcOf(image)));
    if (profileImage) return usableAvatarUrl(srcOf(profileImage));
    return undefined;
  }

  if (platform === "threads") {
    const images = Array.from(element.querySelectorAll<HTMLImageElement>("img")).filter(
      (image) => !image.closest("[data-aftersee-ignore]"),
    );
    const altOf = (image: HTMLImageElement): string => (image.getAttribute("alt") ?? "").trim().toLowerCase();
    if (handle) {
      const byAlt = images.find((image) => {
        const alt = altOf(image);
        return alt.includes(`${handle}'s profile`) || alt === handle || alt === `@${handle}`;
      });
      if (byAlt) return usableAvatarUrl(srcOf(byAlt));
      const byProfileLink = images.find((image) => {
        const anchor = image.closest<HTMLAnchorElement>("a[href]");
        if (!anchor) return false;
        const path = hrefPathOf(anchor.href).replace(/\/+$/, "").toLowerCase();
        return path === `/@${handle}`;
      });
      if (byProfileLink) return usableAvatarUrl(srcOf(byProfileLink));
    }
    const profilePicture = images.find((image) => /profile (?:picture|photo)/i.test(altOf(image)));
    if (profilePicture) return usableAvatarUrl(srcOf(profilePicture));
    return undefined;
  }

  return undefined;
}

/** Hidden nodes (aria-hidden / display:none) never carry the visible avatar. */
function isHiddenNodeLike(node: Element): boolean {
  if (node.closest("[hidden], .hidden")) return true;
  if (node.closest('[aria-hidden="true"]')) return true;
  for (let current: Element | null = node; current; current = current.parentElement) {
    const style = (current as HTMLElement).style;
    if (style && (style.display === "none" || style.visibility === "hidden")) return true;
  }
  return false;
}

const AVOID_AUTHOR =
  new RegExp(
    `^(?:${Array.from(
      new Set([
        "facebook", "instagram", "threads", "meta", "see original",
        ...ACTION_LABELS, ...AUTH_CHROME_LABELS, ...MORE_LABELS, ...LESS_LABELS,
        ...TRANSLATION_LABELS, ...REPLY_LABELS, ...AD_LABELS,
        "like", "comment", "share", "follow", "following", "see more", "see translation",
        "更多", "讚", "留言", "分享", "翻譯", "翻译", "查看翻譯", "查看翻译", "見翻譯", "见翻译",
      ].map(escapeRegExp)),
    ).join("|")})$`,
    "iu",
  );
const RESERVED_HANDLES = new Set([
  "home.php",
  "watch",
  "groups",
  "profile.php",
  "people",
  "pages",
  "reel",
  "reels",
  "photo",
  "photos",
  "share",
  "login",
  "stories",
  "explore",
  "hashtag",
  "permalink.php",
  "story.php",
  "l.php",
]);

/**
 * Feed DOMs are full of anchors that are not people: tracking redirects,
 * hashtag chips, "Online status: Active" accessibility labels, link-preview
 * domains. Keeping those as authors is worse than keeping "Unknown".
 */
export function isPlausibleAuthor(
  name: string,
  options?: { allowStandaloneDomain?: boolean },
): boolean {
  const value = name.trim();
  if (!value || value.length > 80) return false;
  if (/[\n\r]/.test(value)) return false;
  if (/^[#@]/.test(value)) return false;
  if (/URLDEFENSE|online status|^active$/i.test(value)) return false;
  if (/^https?:\/\//i.test(value)) return false;
  if (/\.(com|net|org|io)\b/i.test(value)) {
    // Some Facebook pages are named after their brand domain ("Example Brand").
    // Only a single-label domain is allowed, and only where the caller opts in;
    // link-preview hosts and multi-label shims stay rejected everywhere.
    const standaloneDomain = /^[A-Za-z0-9-]+\.(?:com|net|org|io)$/i.test(value);
    if (!(options?.allowStandaloneDomain && standaloneDomain)) return false;
  }
  if (/^watch[A-Za-z0-9]{12,}$/i.test(value)) return false;
  // Link shims (l.facebook.com/...) can leak their host into the anchor text:
  // "l.facebook.comExample Brand". Two or more hostname labels at the start
  // are never a person, while "Mr. Beast" (one dot) still is.
  if (/^(?:[a-z0-9-]+\.){2,}/i.test(value)) return false;
  // Short Meta link shims (m.me, l.facebook.com) leak into anchor text too:
  // "m.mePhotos from <page>'s post<token>".
  if (/^(?:m|l|lm|www)\.(?:me|facebook\.com|messenger\.com)[a-z0-9]/i.test(value)) return false;
  if (/^photos from .*'s post/i.test(value)) return false;
  // Video cards can expose the whole "watch <title> #tag #tag<token>" call to
  // action as the heading. A real page name never starts with that CTA.
  if (/^(watch|view|see|listen)\s/i.test(value) && value.length > 20) return false;
  // A photo's accessibility text describes the image, never a person: the
  // suggested-friend module rendered "Profile picture of Example User, who is a
  // mutual friend" on a profile link and it was stored as the author name.
  const avatarLabel = new RegExp(
    `^(?:${[
      ...AVATAR_ALT_WORDS,
      "profile picture", "profile photo", "cover photo", "timeline photo", "profile video",
    ].sort((left, right) => right.length - left.length).map(escapeRegExp).join("|")})(?:$|[\\s,·:：])`,
    "iu",
  );
  if (avatarLabel.test(value)) {
    return false;
  }
  if (
    /(?:\bwho is a mutual friend\b|\bwelcher ein gemeinsamer freund ist\b|\bqui est un ami en commun\b|\bque es un amigo en común\b|\bche è un amico in comune\b|\bque é um amigo em comum\b|\bdie een wederzijdse vriend is\b|\bktóry jest wspólnym znajomym\b|\bкоторый является общим другом\b|\bortak bir arkadaş\b|\blà bạn chung\b|\bteman bersama\b|的共同好友|共同朋友)/iu.test(value)
  ) return false;
  if (/^(?:大頭貼|大頭照|大头贴|大头照|頭像|头像|封面相片|封面照片|個人頭像|个人头像|\p{L}+\s*(?:頭像|头像))(?=$|[\s,·:：])/iu.test(value)) return false;
  return !AVOID_AUTHOR.test(value);
}

/**
 * Read the platform-native author id out of a profile link, when the link
 * shape proves one. Handles get renamed, so this is the only identity a card
 * can give us; when the link has no id, return undefined instead of inventing
 * one from the handle.
 */
export function authorIdFromHref(platform: Platform, href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  let url: URL;
  try {
    // Relative links are common in feeds; only the path/search matter here.
    url = new URL(href, "https://www.example.com");
  } catch {
    return undefined;
  }
  const path = url.pathname.replace(/\/+$/, "");
  const queryId = url.searchParams.get("id")?.trim();
  const segment = (value: string | undefined): string | undefined =>
    value && /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(value) ? value : undefined;

  switch (platform) {
    case "x": {
      // X exposes the rest_id on some surfaces as /i/user/<id>.
      return path.match(/^\/i\/user\/(\d+)$/)?.[1];
    }
    case "facebook": {
      if (/\/profile\.php$/.test(path) && queryId && /^\d{4,}$/.test(queryId)) return queryId;
      const people = path.match(/^\/(?:people|user|pages)\/(?:[^/]+\/)?(\d{4,})$/);
      if (people) return people[1];
      // A single vanity segment (`/jane.doe`) is stable enough to store as the
      // id; reserved routes are not profiles and never qualify.
      const vanity = path.match(/^\/([A-Za-z0-9._-]{2,})$/)?.[1];
      if (vanity && !/\.php$/i.test(vanity) && !RESERVED_HANDLES.has(vanity.toLowerCase())) return vanity;
      return undefined;
    }
    case "reddit": {
      const user = path.match(/^\/(?:user|u)\/([A-Za-z0-9_-]{2,})$/)?.[1];
      if (user) return user;
      return queryId && /^t2_[A-Za-z0-9]+$/.test(queryId) ? queryId : undefined;
    }
    case "hackernews": {
      return queryId && /^[A-Za-z0-9_-]{2,}$/.test(queryId) ? queryId : undefined;
    }
    case "bluesky": {
      const handle = path.match(/^\/profile\/([^/]+)$/)?.[1];
      return handle && /^did:[a-z]+:[A-Za-z0-9]+$/.test(handle) ? handle : undefined;
    }
    case "weibo": {
      return path.match(/^\/(?:u\/)?(\d{5,})$/)?.[1];
    }
    case "zhihu": {
      return segment(path.match(/^\/people\/([^/]+)$/)?.[1]);
    }
    case "xiaohongshu": {
      return segment(path.match(/^\/user\/profile\/([^/]+)$/)?.[1]);
    }
    case "douyin": {
      return segment(path.match(/^\/user\/([^/]+)$/)?.[1]);
    }
    case "youtube": {
      return path.match(/^\/channel\/(UC[A-Za-z0-9_-]{10,})$/)?.[1];
    }
    case "substack": {
      return segment(path.match(/^\/@([A-Za-z0-9_-]{2,})$/)?.[1]);
    }
    default:
      return undefined;
  }
}

export function pickAuthor(
  element: HTMLElement,
  platform: Platform,
  selectors: string[],
  options: { exclude?: string[]; allowHandleName?: boolean } = {},
): Author {
  const excluded = (options.exclude ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean);
  for (const selector of selectors) {
    for (const node of Array.from(element.querySelectorAll<HTMLAnchorElement>(selector))) {
      if (node.closest("[data-aftersee-ignore]")) continue;
      if (node.getAttribute("aria-hidden") === "true") continue;
      const name = normalizeWhitespace(node.innerText || node.textContent || "");

      let handle: string | undefined;
      try {
        const path = new URL(node.href).pathname.replace(/\/+$/, "");
        if (/^\/(?:home\.php|watch|hashtag|groups|photo|reel|share|login)(?:\/|$)/.test(path)) continue;
        const match = path.match(/^\/(?:@)?([^/]+)$/);
        const candidate = match?.[1];
        if (candidate && !RESERVED_HANDLES.has(candidate.toLowerCase())) handle = candidate;
      } catch {
        handle = undefined;
      }
      // Some surfaces (Threads profiles with dotted handles) only render the
      // handle, no display name. "example.creator" is rejected as a
      // person's name but is exactly the anchor's profile handle, so accept it
      // when the text is the handle itself rather than a host/CTA.
      const handleName =
        options.allowHandleName === true &&
        handle !== undefined &&
        (name.toLowerCase() === handle.toLowerCase() || name.toLowerCase() === `@${handle.toLowerCase()}`) &&
        /^[A-Za-z0-9_][A-Za-z0-9._-]{1,30}$/.test(name.replace(/^@/, ""));
      if (!handleName && !isPlausibleAuthor(name)) continue;
      if (excluded.includes(name.toLowerCase())) continue;
      if (parsePermalink(node.href, platform)) continue;

      const anchorImage = node.querySelector("img");
      const avatar =
        anchorImage?.currentSrc ||
        anchorImage?.src ||
        authorAvatar(element, platform, { handle, name });
      return {
        name,
        handle,
        url: safeHttpUrl(node.href),
        avatar: usableAvatarUrl(avatar),
        id: authorIdFromHref(platform, node.href),
      };
    }
  }
  return { name: "Unknown" };
}

export function postedLabelFrom(element: HTMLElement): { label: string | null; at: number | null } {
  const time = element.querySelector("time[datetime]");
  const datetime = time?.getAttribute("datetime");
  if (datetime) {
    const parsed = Date.parse(datetime);
    return { label: time?.textContent?.trim() ?? datetime, at: Number.isNaN(parsed) ? null : parsed };
  }

  const labelled = Array.from(element.querySelectorAll<HTMLElement>("[aria-label]")).find((node) => {
    const label = node.getAttribute("aria-label") ?? "";
    return /\b\d{1,2}:\d{2}\b/.test(label) || /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(label);
  });
  if (labelled) {
    const label = labelled.getAttribute("aria-label")!.trim();
    const parsed = Date.parse(label);
    if (!Number.isNaN(parsed)) return { label, at: parsed };
  }

  // Relative labels are lowercase units and the whole label is just "3h",
  // optionally followed by a separator / "(edited)". Do not use a loose
  // prefix match: "17M views" (uppercase M, trailing words) is a stat, never
  // 17 minutes. Analytics links are excluded as well.
  const RELATIVE_LABEL = /^\d+\s*(?:s|m|h|d|w|y)(?:\s*[·•]\s*(?:\(?edited\)?)?|\s*\(?edited\)?)?$/;
  const relative = Array.from(element.querySelectorAll<HTMLElement>("a span, a[role='link'] span"))
    .filter((node) => !node.closest('a[href*="/analytics"]'))
    .map((node) => normalizeWhitespace(node.textContent || ""))
    .find((text) => RELATIVE_LABEL.test(text) || /^(just now|yesterday)$/i.test(text));

  if (relative) return { label: relative, at: parseRelativeTime(relative) };
  return { label: null, at: null };
}

const COMPACT_SUFFIX: Record<string, number> = {
  k: 1_000,
  m: 1_000_000,
  b: 1_000_000_000,
  // East Asian shorthand: 千 = 1e3, 萬/万 = 1e4, 億/亿 = 1e8. `w` is the
  // ASCII spelling of 万 used by Chinese sites and stream overlays.
  w: 10_000,
  千: 1_000,
  萬: 10_000,
  万: 10_000,
  億: 100_000_000,
  亿: 100_000_000,
};

/**
 * Parse the count shorthands feeds show: "1,234", "1.2K", "3千", "1.5萬",
 * "2M". Returns undefined for anything without a leading number so a label
 * like "Like" never becomes 0.
 */
export function parseCompactCount(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const text = raw.replace(/\u00a0/g, " ").replace(/\u3000/g, " ");
  const match = text.match(/(\d[\d,]*(?:\.\d+)?)\s*([KkMmBbWw千萬万億亿])?/);
  if (!match) return undefined;
  const numeric = Number(match[1]!.replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return undefined;
  const suffix = match[2];
  const factor = suffix ? (COMPACT_SUFFIX[suffix] ?? COMPACT_SUFFIX[suffix.toLowerCase()] ?? 1) : 1;
  const value = Math.round(numeric * factor);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Stats counters that hold one number. `reactionTypes` is a breakdown of
 * several counters, so label scans must never write into it.
 */
export type StatField = Exclude<keyof PostStats, "reactionTypes" | "heat">;

export interface StatRule {
  field: StatField;
  /** Label words that introduce this metric, in any supported language. */
  label: RegExp;
}

/**
 * Shared label vocabulary. A card only needs to expose the label next to the
 * number (before or after it) for the count to be picked up; labels the card
 * does not show simply produce no field.
 */
export const DEFAULT_STAT_RULES: StatRule[] = [
  {
    field: "reactions",
    label: /(?:likes?|reactions?|liked|likers|讚|赞|喜歡|喜欢|いいね|좋아요|좋아함|공감|me gusta|me gustan|reacciones?|reacción|j'aime|j’aime|réactions?|réaction|aime|gefällt mir|gefällt|reaktionen?|reaktion|curtidas?|curtir|gostos?|reações?|reação|mi piace|piace|reazioni|reazione|vind-ik-leuks|vind-ik-leuk|vind ik leuk|leuk vinden|polubienia|polubienie|lubię to|reakcje|reakcja|нравится|лайки|лайк|реакции|реакция|вподобання|подобається|реакції|реакція|beğeni|beğeniler|beğendim|tepkiler|tepki|thích|lượt thích|cảm xúc|suka|menyukai|reaksi|أعجبني|إعجاب|إعجابات|ถูกใจ|รีแอ็กชัน|पसंद|लाइक|אהבתי|לייקים|gilla-markeringar|gillar|gilla|synes godt om|liker|to se mi líbí|líbí se mi|reakce|îmi place|aprecieri|reacții|μου αρέσει|αρέσει|αντιδράσεις|tetszik|kedvelések|tykkäykset|tykkäys|tykkää)/i,
  },
  {
    field: "comments",
    label: /(?:comments?|replies|reply|comment|留言|評論|评论|回覆|回复|返信|コメント|댓글|답글|comentarios?|comentario|comentários?|comentário|respuestas?|respuesta|responder|commentaires?|commentaire|réponses?|réponse|répondre|reponses?|reponse|kommentare?|kommentar|antworten|antwort|respostas?|resposta|commenti|commento|risposte|rispondi|risposta|reacties|reactie|opmerkingen|antwoorden|komentarze|komentarz|odpowiedzi|odpowiedź|комментарии|комментарий|комментариев|ответы|ответ|коментарі|коментар|відповіді|відповідь|yorumlar|yorum|yanıtlar|yanıt|cevaplar|bình luận|phản hồi|komentar|balasan|تعليقات|تعليق|ردود|رد|ความคิดเห็น|ตอบกลับ|टिप्पणियाँ|टिप्पणी|תגובות|תגובה|kommentarer|kommentar|svar|kommentit|kommentti|vastaukset|vastaus|komentáře|komentář|odpovědi|odpověď|comentarii|comentariu|răspunsuri|răspuns|σχόλια|σχόλιο|απαντήσεις|απάντηση|hozzászólások|hozzászólás|kommentek|válaszok)/i,
  },
  {
    field: "reposts",
    label: /(?:reposts?|reposted|retweets?|轉發|转发|轉貼|转贴|リポスト|리포스트|republicaciones|republicación|republicar|republicado|republicada|republicados|republicadas|reposteados|reposteos|reposteo|republications|republication|republier|republié|reposten|reposte|republicações|republicação|repostar|repostou|ripubblicazioni|ripubblicazione|ripubblica|reposty|repostuj|репосты|репост|ретвиты|ретвит|репости|yeniden paylaşımlar|yeniden paylaşım|yeniden paylaş|đăng lại|posting ulang|post ulang|إعادة النشر|إعادات النشر|إعادة تغريد|รีโพสต์|रीपोस्ट|uudelleenjulkaisut|uudelleenjulkaisu|repostări|repostare|αναδημοσιεύσεις|αναδημοσίευση)/i,
  },
  {
    field: "shares",
    label: /(?:shares?|shared|分享|シェア|공유|compartidos|compartido|compartir|partages?|partager|geteilt|teilen|compartilhamentos|compartilhamento|compartilhar|condivisioni|condivisione|condividi|gedeeld|delen|udostępnienia|udostępnienie|udostępnij|udziały|поделиться|поделились|поширено|поділитися|поширення|(?<!yeniden )paylaş|chia sẻ|bagikan|dibagikan|مشاركات|مشاركة|แชร์|शेयर|שיתופים|שיתוף|delningar|delning|delinger|deling|jaot|jako|sdílení|sdílet|partajări|distribuiri|κοινοποιήσεις|κοινοποίηση|μοιρασμός|megosztások|megosztás)/i,
  },
  {
    field: "views",
    label: /(?:views?|觀看|观看|播放|閲覧|表示回数|再生回数|조회수|조회|시청|visualizaciones|visualización|visualizações|visualização|vistas|vues|affichages|affichage|aufrufe|aufruf|ansichten|ansicht|visualizzazioni|visualizzazione|weergaven|weergave|wyświetlenia|wyświetleń|wyświetlenie|просмотры|просмотр|просмотров|перегляди|перегляд|görüntülenme|görüntüleme|görüntülenmeler|lượt xem|tayangan|dilihat|penayangan|مشاهدات|مشاهدة|การดู|दृश्य|देखा गया|צפיות|näyttökerrat|katselut|visningar|visninger|zobrazení|zhlédnutí|vizualizări|προβολές|εμφανίσεις|megtekintés|megtekintések)/i,
  },
];

const COUNT_TOKEN = "(\\d[\\d,]*(?:\\.\\d+)?\\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?)";

function countNear(text: string, label: RegExp): number | undefined {
  const flags = label.flags.replace(/g/g, "");
  const source = label.source;
  const before = new RegExp(`${COUNT_TOKEN}\\s*(?:${source})`, flags);
  const after = new RegExp(`(?:${source})\\s*[:：]?\\s*[^\\d]{0,6}?${COUNT_TOKEN}`, flags);
  const match = before.exec(text) ?? after.exec(text);
  if (!match) return undefined;
  return parseCompactCount(match[1]);
}

export interface StatsScanOptions {
  /** Nested card selector (quote/crosspost); its metrics belong to that card. */
  ownerSelector?: string;
  /** Extra text containers to scan beyond buttons/labels/counters. */
  textSelectors?: string[];
  /** Extra raw strings to scan before the DOM (already extracted labels). */
  extraText?: string[];
  rules?: StatRule[];
}

const STAT_TEXT_SELECTOR =
  "button, [role='button'], a, [aria-label], [data-testid*='count'], [data-testid*='Count'], [class*='count'], [class*='Count'], [class*='stat'], [class*='Stat']";

function isInNestedOwner(root: HTMLElement, node: Element, ownerSelector?: string): boolean {
  if (!ownerSelector) return false;
  const owner = node.closest(ownerSelector);
  return Boolean(owner && owner !== root && root.contains(owner));
}

function statTexts(root: HTMLElement, options: StatsScanOptions): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const value = normalizeWhitespace(raw ?? "");
    if (!value || value.length > 64 || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };

  for (const extra of options.extraText ?? []) push(extra);
  for (const node of Array.from(root.querySelectorAll<Element>("[aria-label], [title]"))) {
    if (isInNestedOwner(root, node, options.ownerSelector)) continue;
    push(node.getAttribute("aria-label"));
    push(node.getAttribute("title"));
  }
  const selector = [STAT_TEXT_SELECTOR, ...(options.textSelectors ?? [])].join(", ");
  for (const node of Array.from(root.querySelectorAll<Element>(selector))) {
    if (isInNestedOwner(root, node, options.ownerSelector)) continue;
    push(node.textContent);
  }
  return out;
}

/**
 * Populate PostStats from what the card visibly shows. Every platform labels
 * its counters differently but exposes the number next to the action word, so
 * scan the card's short text/labels instead of hard-coding per-site DOM.
 */
export function statsFromVisible(
  element: HTMLElement,
  options: StatsScanOptions = {},
): PostStats | undefined {
  const rules = options.rules ?? DEFAULT_STAT_RULES;
  const texts = statTexts(element, options);
  const stats: PostStats = {};
  for (const rule of rules) {
    for (const text of texts) {
      const value = countNear(text, rule.label);
      if (value !== undefined) {
        stats[rule.field] = value;
        break;
      }
    }
  }
  return Object.keys(stats).length > 0 ? stats : undefined;
}

/** Media owned by a card, excluding images inside embedded quoted cards. */
export function mediaScoped(element: HTMLElement, ownerSelector?: string, limit = 12): MediaRef[] {
  return extractMediaScoped(element, { ownerSelector, limit });
}

/** Drop the quoted card's media from the outer card's gallery by URL. */
export function excludeMedia(media: MediaRef[], excluded: MediaRef[]): MediaRef[] {
  if (excluded.length === 0) return media;
  const urls = new Set(excluded.map((item) => item.url));
  const paths = new Set(
    excluded
      .map((item) => {
        try {
          return new URL(item.url).pathname;
        } catch {
          return null;
        }
      })
      .filter((value): value is string => Boolean(value)),
  );
  return media.filter((item) => {
    if (urls.has(item.url)) return false;
    try {
      return !paths.has(new URL(item.url).pathname);
    } catch {
      return true;
    }
  });
}

/**
 * Video stills that Instagram/Threads serve as ordinary <img> thumbnails. The
 * CDN path is not distinctive: Threads puts a base64url JSON `efg` query param
 * on the URL, whose `vencode_tag` says `video_first_frame_thumbnail` /
 * `video_user_selected_thumbnail` (vs `regular_photo`). X video posters use
 * dedicated amplify/ext/tweet video thumb paths.
 */
export function isVideoThumbnailUrl(raw: string): boolean {
  if (!raw) return false;
  if (
    /(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb|video_(?:first_frame|user_selected)_thumbnail|video_thumbnail)/i.test(
      raw,
    )
  ) {
    return true;
  }
  let decoded = "";
  try {
    const efg = new URL(raw).searchParams.get("efg");
    if (efg) {
      const base64 = efg.replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
      decoded = atob(padded);
    }
  } catch {
    decoded = "";
  }
  return /video_(?:first_frame|user_selected)_thumbnail|video_thumbnail/i.test(decoded);
}

export interface QuotedInput {
  platform: Platform;
  externalId?: string;
  url?: string | null;
  author?: Author;
  text?: string;
  media?: MediaRef[];
  postedAt?: number | null;
  postedLabel?: string | null;
  lang?: string;
  translatedFrom?: string;
  sourceText?: string;
  stats?: PostStats;
  topics?: string[];
  unavailable?: boolean;
  /** 2 when this quoted post itself contains another quoted post. */
  innerDepth?: number;
}

/** Build a QuotedRef with the caps the schema enforces. */
export function makeQuoted(input: QuotedInput): QuotedRef {
  return {
    platform: input.platform,
    externalId: input.externalId || undefined,
    url: safeHttpUrl(input.url ?? "") ?? null,
    author: input.author ?? { name: "Unknown" },
    text: normalizeWhitespace(input.text ?? "").slice(0, 4000),
    media: (input.media ?? []).slice(0, 6),
    postedAt: input.postedAt ?? null,
    postedLabel: input.postedLabel?.slice(0, MAX_LABEL_LENGTH) ?? null,
    ...(input.lang ? { lang: input.lang } : {}),
    ...(input.translatedFrom ? { translatedFrom: input.translatedFrom } : {}),
    ...(input.sourceText ? { sourceText: input.sourceText.slice(0, MAX_QUOTED_TEXT) } : {}),
    ...(input.stats && Object.keys(input.stats).length > 0 ? { stats: input.stats } : {}),
    ...(input.topics && input.topics.length > 0 ? { topics: input.topics.slice(0, 20) } : {}),
    ...(input.unavailable ? { unavailable: true } : {}),
    ...(input.innerDepth && input.innerDepth > 1 ? { innerDepth: Math.min(input.innerDepth, 2) } : {}),
  };
}

export function buildDraft(input: ExtractionInput): PostDraft | null {
  const {
    platform,
    element,
    permalink,
    author,
    text,
    media,
    context,
    postedAt = null,
    postedLabel = null,
    stats = null,
    quoted = null,
    kind = undefined,
    outboundUrl = null,
    capturedAt = Date.now(),
  } = input;

  const cleanText = normalizeWhitespace(text).slice(0, MAX_TEXT_LENGTH);
  if (!permalink && cleanText.length < 12 && media.length === 0) return null;
  if (!permalink && cleanText.length < 2) return null;

  const adSignals = Array.from(new Set([...detectAdSignals(element), ...(input.adSignals ?? [])]));
  const isAd = adSignals.length > 0;
  const isForum = deriveForum(platform, context.surface);
  const hasMedia = media.length > 0;
  const finalContext = isAd ? { ...context, sponsored: true } : context;
  const cleanStats = stats && Object.keys(stats).length > 0 ? stats : undefined;
  const cleanQuoted = quoted ?? undefined;
  const cleanOutbound = safeHttpUrl(outboundUrl ?? "") ?? undefined;
  const extras = {
    ...(cleanStats ? { stats: cleanStats } : {}),
    ...(cleanQuoted ? { quoted: cleanQuoted } : {}),
    ...(input.replyToId ? { replyToId: input.replyToId } : {}),
    ...(input.replyTo?.length ? { replyTo: input.replyTo } : {}),
    ...(input.replyToPost ? { replyToPost: input.replyToPost } : {}),
    ...(cleanOutbound ? { outboundUrl: cleanOutbound } : {}),
    ...(input.lang ? { lang: input.lang } : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.durationSec != null ? { durationSec: input.durationSec } : {}),
    ...(input.edited ? { edited: true } : {}),
    ...(input.translatedFrom ? { translatedFrom: input.translatedFrom } : {}),
    ...(input.sourceText ? { sourceText: input.sourceText.slice(0, MAX_TEXT_LENGTH) } : {}),
    ...(input.topics?.length ? { topics: input.topics } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.audio ? { audio: input.audio } : {}),
    ...(input.coauthors?.length ? { coauthors: input.coauthors } : {}),
    ...(input.audience ? { audience: input.audience } : {}),
    ...(input.location ? { location: input.location } : {}),
    ...(input.linkPreview ? { linkPreview: input.linkPreview } : {}),
    ...(input.subtype ? { subtype: input.subtype } : {}),
    ...(input.pollOptions?.length ? { pollOptions: input.pollOptions } : {}),
    ...(input.articleTitle ? { articleTitle: input.articleTitle } : {}),
    ...(input.flair ? { flair: input.flair } : {}),
    ...(input.nsfw ? { nsfw: true } : {}),
    ...(input.spoiler ? { spoiler: true } : {}),
    ...(input.paywalled ? { paywalled: true } : {}),
  };

  const externalId = permalink?.externalId;
  if (!externalId) {
    // Content-derived ids keep unlinked cards deduped, but they are not links.
    const id = derivedExternalId(
      platform,
      author.name,
      cleanText,
      media.map((item) => item.url),
    );
    return {
      platform,
      externalId: id,
      idQuality: "derived",
      kind:
        kind ??
        (media.some((item) => item.kind === "video" || item.kind === "poster")
          ? "video"
          : media.length > 0
            ? "photo"
            : "post"),
      url: null,
      shareUrl: null,
      author,
      text: stripTruncation(cleanText),
      media,
      context: finalContext,
      postedAt,
      postedLabel: postedLabel ? postedLabel.slice(0, MAX_LABEL_LENGTH) : null,
      capturedAt,
      isAd,
      isForum,
      hasMedia,
      adSignals,
      ...extras,
    };
  }

  return {
    platform,
    externalId,
    idQuality: "canonical",
    kind: kind ?? (permalink.kind as PostKind),
    // A Facebook link carries short-lived signed query parameters. Store its
    // canonical form so it still opens later. Other platforms may need the
    // observed URL (Xiaohongshu's xsec_token), so keep the fallback there.
    url: platform === "facebook" ? permalink.canonicalUrl : permalink.observedUrl,
    shareUrl: permalink.canonicalUrl,
    author,
    text: stripTruncation(cleanText),
    media,
    context: finalContext,
    postedAt,
    postedLabel: postedLabel ? postedLabel.slice(0, MAX_LABEL_LENGTH) : null,
    capturedAt,
    isAd,
    isForum,
    hasMedia,
    adSignals,
    ...extras,
  };
}

/** Generic fallback used by adapters when their message selector misses. */
export function genericText(element: HTMLElement, authorName: string): string {
  return collectText(element, { exclude: [authorName], maxLength: 6000 });
}

export function mediaFor(element: HTMLElement): MediaRef[] {
  return extractMedia(element);
}
