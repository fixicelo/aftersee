import {
  authorIdFromHref,
  buildDraft,
  excludeMedia,
  genericText,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped, isAvatarMediaUrl } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, LinkPreview, MediaRef, PostDraft, QuotedRef, Surface } from "../../../types";
import { labelText, ownerProfileAnchors, profileHandleOf, surfaceOf } from "./shared";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

/**
 * The focused post of a thread puts the display name and the `@handle` inside
 * one profile anchor, so its text reads "Bluesky @example.handle". The handle is
 * already carried separately in `author.handle`; keep the name alone.
 */
function displayNameWithoutHandle(text: string, handle: string): string {
  if (!handle) return text;
  const suffix = `@${handle.toLowerCase()}`;
  if (!text.toLowerCase().endsWith(suffix)) return text;
  const stripped = text.slice(0, text.length - suffix.length).trim();
  return stripped || text;
}

function authorOf(element: HTMLElement, handle: string, scope: ParentNode = element): Author {
  const profileAnchors = ownerProfileAnchors(element, scope);
  const lowerHandle = handle.toLowerCase();
  const labelled = profileAnchors.map((anchor) => {
    const text = normalizeWhitespace(anchor.textContent ?? "");
    const aria = normalizeWhitespace(anchor.getAttribute("aria-label") ?? "").toLowerCase();
    return { anchor, text, displayName: displayNameWithoutHandle(text, handle), aria };
  });
  // The handle link and the display-name link point at the same profile and
  // normally carry the same accessible label. That shared label is a
  // structural tie-break that works in any interface language; the English
  // "View profile" text below is an alternative fallback.
  const handleAria =
    labelled.find(({ text }) => {
      const lower = text.toLowerCase();
      return lower === `@${lowerHandle}` || lower === lowerHandle;
    })?.aria ?? "";
  const candidates = labelled
    .map(({ anchor, text, displayName, aria }) => ({
      anchor,
      text: displayName,
      viewProfile: aria === "view profile",
      handleLabelMatch: handleAria.length > 0 && aria === handleAria,
    }))
    .filter(({ text }) => {
      const lower = text.toLowerCase();
      return (
        text.length > 0 &&
        !text.startsWith("@") &&
        lower !== lowerHandle &&
        lower !== `@${lowerHandle}` &&
        !/^reposted by\b/i.test(text) &&
        !/^(?:follow|following|follow back|view profile)$/i.test(text)
      );
    });
  const matching = candidates.filter(
    ({ anchor }) => profileHandleOf(anchor)?.toLowerCase() === lowerHandle,
  );
  const chosen =
    matching.find(({ handleLabelMatch }) => handleLabelMatch) ??
    matching.find(({ viewProfile }) => viewProfile) ??
    matching[0] ??
    candidates.find(({ handleLabelMatch }) => handleLabelMatch) ??
    candidates.find(({ viewProfile }) => viewProfile) ??
    candidates[0];

  // The display-name anchor is usually the one labelled "View profile"; its
  // href also holds the avatar <img>. The old selector matched the avatar link
  // (empty text) and fell back to the handle.
  const avatarNode =
    profileAnchors
      .map((anchor) => anchor.querySelector<HTMLImageElement>("img"))
      .find((img): img is HTMLImageElement => img !== null) ??
    Array.from(scope.querySelectorAll<HTMLImageElement>('img[alt*="avatar" i]')).find(
      (img) => img.closest(ITEM_SELECTOR) === element,
    );
  const didAnchor = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/profile/did:"]')).find(
    (anchor) => anchor.closest(ITEM_SELECTOR) === element,
  );
  const id =
    (didAnchor ? authorIdFromHref("bluesky", didAnchor.href) : undefined) ??
    (handle.startsWith("did:") ? handle : undefined);
  return {
    name: chosen?.text || handle || "Unknown",
    handle: handle || undefined,
    url: handle ? `https://bsky.app/profile/${handle}` : undefined,
    avatar: safeHttpUrl(avatarNode?.currentSrc || avatarNode?.src) ?? undefined,
    id,
  };
}

/** Only the profile's own header can describe this author's follower count. */
function profileHandleFromLocation(): string | undefined {
  const href = location.href;
  if (surfaceOf(href) !== "profile") return undefined;
  try {
    const match = new URL(href).pathname.match(/^\/profile\/([^/]+)/);
    if (!match) return undefined;
    try {
      return decodeURIComponent(match[1]!);
    } catch {
      return match[1]!;
    }
  } catch {
    return undefined;
  }
}

function followersAnchorFor(doc: Document, handle: string): HTMLAnchorElement | null {
  const preferred = doc.querySelector<HTMLAnchorElement>(
    'a[data-testid="profileHeaderFollowersButton"]',
  );
  if (preferred) return preferred;
  const wanted = `/profile/${handle}/followers`.toLowerCase();
  for (const anchor of Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    let path = "";
    try {
      path = decodeURIComponent(new URL(anchor.getAttribute("href") ?? "", "https://bsky.app").pathname);
    } catch {
      continue;
    }
    const normalized = path.replace(/\/+$/, "").toLowerCase();
    if (normalized === wanted) return anchor;
  }
  return null;
}

/**
 * The exact count is in the follower button's aria-label; the visible text is
 * the compact form ("<count> followers"). Attach these only when the page URL is
 * a profile for this very author, never on home/search/post pages.
 */
function followersOf(element: HTMLElement, handle: string): Pick<Author, "followers" | "followersLabel"> | null {
  const pageHandle = profileHandleFromLocation();
  if (!pageHandle || !handle || pageHandle.toLowerCase() !== handle.toLowerCase()) return null;
  const doc = element.ownerDocument ?? document;
  const anchor = followersAnchorFor(doc, handle);
  if (!anchor) return null;
  const parseCount = (text: string): number | undefined => {
    const match = text.match(/^([\d.,]+\s*[KkMmBbWw]?)(?:\s|$)/);
    return match ? parseCompactCount(match[1]) : undefined;
  };
  const aria = labelText(anchor.getAttribute("aria-label"));
  const visible = labelText(anchor.textContent);
  const followers = parseCount(aria) ?? parseCount(visible);
  const followersLabel = visible && visible.length <= 80 ? visible : undefined;
  if (followers === undefined && !followersLabel) return null;
  return {
    ...(followers !== undefined ? { followers } : {}),
    ...(followersLabel ? { followersLabel } : {}),
  };
}

export { authorOf, profileHandleFromLocation, followersAnchorFor, followersOf };
