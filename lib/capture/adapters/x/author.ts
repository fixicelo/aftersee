import {
  authorAvatar,
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  isVideoThumbnailUrl,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { MAX_MEDIA_PER_POST } from "../../../validate";
import { extractMedia } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import { xSnowflakeTime } from "../../id-time";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import type { OwnStatus } from "./shared";
import { hrefPath, inNestedArticle } from "./shared";
import {
  NOISE_LINE,
  SHOW_MORE_TEXT,
  TRANSLATION_MARKER,
  UNAVAILABLE_QUOTE,
  VERIFIED_BADGE_LABEL,
  isVerifiedBadgeSvg,
} from "./chrome";

/**
 * X renders post cards either as `article[data-testid="tweet"]` /
 * `[role="article"]` with an inner `time[datetime]`, or as presentational
 * `article` elements with plain `div[dir="auto"]` text and no stable test
 * ids. Any article that owns a /<handle>/status/<id> link is a post card.
 */
const ITEM_SELECTOR = 'article[data-testid="tweet"], article[role="article"], article';
const STATUS_HREF = /^\/([A-Za-z0-9_]+)\/status\/(\d+)/;
const PROFILE_PATH = /^\/[A-Za-z0-9_]+$/;

const QUOTE_HOLDER_SELECTOR =
  '[data-testid="quoteTweet"], blockquote, [data-slot="embedded-tweet-frame"], div[role="link"], div[role="button"]';
/** The video player wrapper and the overlays it owns (credit, clock, controls).
 * They are chrome, never tweet text. */
const VIDEO_CHROME_SELECTOR =
  'video, [aria-label="Video"], [data-testid="videoPlayer"], [data-testid="videoComponent"]';
const MAX_QUOTE_FOLD_DEPTH = 3;
/** Live verified badges are SVGs referencing the verified sprite. */
const VERIFIED_BADGE_NODE_SELECTOR = '[aria-label], [title], title, [data-testid], svg';
/** Video-player chrome ("00:00 / 00:37", "00:37") is not tweet copy. */
const MEDIA_CHROME = /^(?:\d{1,2}:\d{2}\s*(?:\/\s*\d{1,2}:\d{2})?\s*)+$/;
/** Author block: name + @handle live next to the avatar, inside an <a>. */
function authorAnchor(element: HTMLElement, status: OwnStatus | null): HTMLAnchorElement | null {
  const wanted = status ? `/${status.handle}` : null;
  const anchors = Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href^="/"]'));
  const match = wanted
    ? anchors.find((anchor) => {
        const path = hrefPath(anchor.href).replace(/\/+$/, "");
        return path === wanted && anchor.innerText.trim().length > 0;
      })
    : null;
  if (match) return match;
  return (
    anchors.find((anchor) => {
      const path = hrefPath(anchor.href);
      return PROFILE_PATH.test(path) && anchor.innerText.trim().length > 0;
    }) ?? null
  );
}

/** X sometimes names the user element with the numeric rest_id. */
function stableUserId(element: HTMLElement): string | undefined {
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(
      '[data-testid^="UserAvatar-Container-"], [data-testid^="User-Name-"], [data-user-id]',
    ),
  )) {
    const fromAttr = node.getAttribute("data-user-id");
    if (fromAttr && /^\d{3,}$/.test(fromAttr.trim())) return fromAttr.trim();
    const fromTestId = node.getAttribute("data-testid")?.match(/(\d{3,})$/)?.[1];
    if (fromTestId) return fromTestId;
  }
  const userLink = element.querySelector<HTMLAnchorElement>('a[href*="/i/user/"]');
  return userLink?.href.match(/\/i\/user\/(\d+)/)?.[1];
}

function verifiedBadgeNode(node: Element): boolean {
  if (isVerifiedBadgeSvg(node)) return true;
  const tag = node.tagName.toLowerCase();
  const label =
    tag === "title"
      ? normalizeWhitespace(node.textContent ?? "")
      : normalizeWhitespace(node.getAttribute("aria-label") ?? node.getAttribute("title") ?? "");
  if (label && VERIFIED_BADGE_LABEL.test(label)) return true;
  const testId = node.getAttribute("data-testid") ?? "";
  return /^(?:icon-verified|verified(?:-badge|-icon)?)$/i.test(testId);
}

/** An icon itself may be aria-hidden for screen readers while still visible;
 * only an aria-hidden ancestor means the whole badge is out of the tree. */
function badgeIsHidden(node: Element): boolean {
  if (node.closest("[hidden], .hidden")) return true;
  if (node.parentElement?.closest('[aria-hidden="true"]')) return true;
  for (let current: Element | null = node; current; current = current.parentElement) {
    const style = (current as HTMLElement).style;
    if (style && (style.display === "none" || style.visibility === "hidden")) return true;
  }
  return false;
}

/**
 * Affiliation badges (for example the platform's affiliation logo `a[href="/X"]`) are
 * image-only profile links rendered in the same header block as the author's
 * verified badge. They look like another profile anchor, but they identify an
 * organization rather than another author and must not suppress the badge.
 */
function isAffiliationBadgeLink(
  other: HTMLAnchorElement,
  path: string,
  badgeNode: Element,
  scope: HTMLElement,
): boolean {
  if (other.innerText.trim().length > 0 || other.querySelector("img") === null) return false;
  const parent = other.parentElement;
  if (parent && parent !== scope && parent.contains(badgeNode)) return true;
  const slug = path.replace(/^\/+|\/+$/g, "").replace(/^@/, "").toLowerCase();
  if (!slug) return false;
  const label = normalizeWhitespace(other.getAttribute("aria-label") ?? other.getAttribute("title") ?? "")
    .replace(/^@/, "")
    .toLowerCase();
  return label === slug;
}

/**
 * True when this element's own author carries a visible verified badge. Scope
 * the badge to the block that also contains the author's name anchor so a
 * quoted author's badge never verifies the outer author; nested quotes, quote
 * link blocks and video chrome are never header badges.
 */
function authorVerified(element: HTMLElement, anchor: HTMLAnchorElement | null): boolean {
  if (!anchor) {
    // Anchor-less quote cards still own exactly one (non-quote) header badge.
    const anchorless = Array.from(
      element.querySelectorAll<HTMLElement>(VERIFIED_BADGE_NODE_SELECTOR),
    ).some(
      (node) => {
        if (!verifiedBadgeNode(node) || badgeIsHidden(node) || inNestedArticle(element, node)) {
          return false;
        }
        const holder = node.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
        if (holder && holder !== element && element.contains(holder)) return false;
        return !node.closest(VIDEO_CHROME_SELECTOR);
      },
    );
    return anchorless;
  }
  const anchorPath = hrefPath(anchor.href).replace(/\/+$/, "");
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(VERIFIED_BADGE_NODE_SELECTOR),
  )) {
    if (!verifiedBadgeNode(node)) continue;
    if (badgeIsHidden(node)) continue;
    if (inNestedArticle(element, node)) continue;
    const holder = node.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
    if (holder && holder !== element && element.contains(holder)) continue;
    if (node.closest(VIDEO_CHROME_SELECTOR)) continue;
    let scope = node.parentElement;
    while (scope && scope !== element && !scope.contains(anchor)) scope = scope.parentElement;
    if (!scope || !scope.contains(anchor)) continue;
    const otherAuthor = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')).some((other) => {
      if (other === anchor) return false;
      if (inNestedArticle(element, other)) return false;
      const otherHolder = other.closest<HTMLElement>(QUOTE_HOLDER_SELECTOR);
      if (otherHolder && otherHolder !== element && element.contains(otherHolder)) return false;
      if (other.closest(VIDEO_CHROME_SELECTOR)) return false;
      const path = hrefPath(other.href).replace(/\/+$/, "");
      if (!PROFILE_PATH.test(path) || path === anchorPath) return false;
      if (isAffiliationBadgeLink(other, path, node, scope)) return false;
      return other.innerText.trim().length > 0 || other.querySelector("img") !== null;
    });
    if (!otherAuthor) return true;
  }
  return false;
}

function authorFor(element: HTMLElement, status: OwnStatus | null): Author {
  const anchor = authorAnchor(element, status);
  const handle = status?.handle ?? (anchor ? hrefPath(anchor.href).replace(/^\/|\/$/g, "") : "");
  const lines = (anchor?.innerText ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const name = lines.find((line) => !line.startsWith("@") && !/^\d+[smhd]$|^\d{1,2}:\d{2}$/i.test(line)) ?? handle;
  const image =
    authorAvatar(element, "x", { handle, name }) ??
    anchor?.querySelector("img") ??
    element.querySelector<HTMLImageElement>(
      '[data-testid^="UserAvatar-Container-"] img, [data-testid^="UserAvatar-Container-"]',
    );
  const avatar = typeof image === "string" ? image : image?.currentSrc || image?.src;
  // Default avatars are not worth a CDN request later.
  const usableAvatar = avatar && !/default_profile_images|default_profile/i.test(avatar) ? safeHttpUrl(avatar) : undefined;
  return {
    name: name || "Unknown",
    handle: handle || undefined,
    url: handle ? `https://x.com/${handle}` : undefined,
    avatar: usableAvatar,
    id: stableUserId(element),
    ...(authorVerified(element, anchor) ? { verified: true } : {}),
  };
}


export { authorAnchor, stableUserId, verifiedBadgeNode, badgeIsHidden, isAffiliationBadgeLink, authorVerified, authorFor };
