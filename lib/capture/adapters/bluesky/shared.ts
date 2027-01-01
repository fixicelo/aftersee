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
import { blueskyPageTypeOf } from "./pages/page-type";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

function outermost(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(ITEM_SELECTOR));
}

function ownerPermalink(element: HTMLElement): Permalink | null {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/post/"]'))) {
    // Quote posts embed a second feed item; their permalink must not win.
    const owner = anchor.closest(ITEM_SELECTOR);
    if (owner && owner !== element && element.contains(owner)) continue;
    const info = parsePermalink(anchor.href, "bluesky");
    if (info) return info;
  }
  return null;
}

function handleFromAria(element: HTMLElement): string | undefined {
  const testId = element.getAttribute("data-testid") ?? "";
  const fromTestId = testId.match(/^(?:feedItem|postThreadItem)-(?:by-)?(.+)$/)?.[1];
  return fromTestId && fromTestId.length > 0 ? fromTestId : undefined;
}

/** The handle of an anchor that points at a profile root (not at a post). */
function profileHandleOf(anchor: HTMLAnchorElement): string | undefined {
  const raw = anchor.getAttribute("href") ?? "";
  let path = raw;
  try {
    path = new URL(raw, "https://bsky.app").pathname;
  } catch {
    // Keep the raw value for the relative-path fallback below.
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // Malformed escapes leave the path as-is.
  }
  return path.match(/^\/profile\/([^/]+)\/?$/)?.[1];
}

function ownerProfileAnchors(element: HTMLElement, scope: ParentNode = element): HTMLAnchorElement[] {
  return Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/profile/"]')).filter(
    (anchor) => anchor.closest(ITEM_SELECTOR) === element && profileHandleOf(anchor) !== undefined,
  );
}

function surfaceOf(href: string): Surface {
  try {
    return blueskyPageTypeOf(new URL(href));
  } catch {
    return "home";
  }
}

function quoteNodeOf(element: HTMLElement): HTMLElement | null {
  return Array.from(element.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).find((node) => node !== element) ?? null;
}

function labelText(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

export { outermost, ownerPermalink, handleFromAria, profileHandleOf, ownerProfileAnchors, surfaceOf, quoteNodeOf, labelText };
