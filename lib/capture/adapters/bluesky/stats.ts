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

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

function ownRepostCount(element: HTMLElement): number | undefined {
  const node = Array.from(element.querySelectorAll<HTMLElement>('[data-testid="repostCount"]')).find(
    (candidate) => candidate.closest(ITEM_SELECTOR) === element,
  );
  if (!node) return undefined;
  return parseCompactCount(normalizeWhitespace(node.textContent ?? ""));
}

/**
 * Counters that Bluesky exposes with stable data-testids. Reading them does
 * not depend on the (localized) aria-label wording.
 */
function ownTestIdCount(element: HTMLElement, testId: string): number | undefined {
  const node = Array.from(element.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)).find(
    (candidate) => candidate.closest(ITEM_SELECTOR) === element,
  );
  if (!node) return undefined;
  for (const raw of [node.textContent ?? "", node.getAttribute("aria-label") ?? ""]) {
    const text = normalizeWhitespace(raw);
    if (!text) continue;
    const match = text.match(/\d[\d,]*(?:\.\d+)?\s*[KkMmBb]?/);
    if (match) {
      const value = parseCompactCount(match[0]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

export { ownRepostCount, ownTestIdCount };
