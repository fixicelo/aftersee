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
import { quoteWrapperOf } from "./quote";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

const MAX_PREVIEW_TITLE = 240;
const MAX_PREVIEW_DESCRIPTION = 600;
const MAX_PREVIEW_SITE_NAME = 80;

function looksLikeSiteName(line: string): boolean {
  return (
    line.length > 0 &&
    line.length <= MAX_PREVIEW_SITE_NAME &&
    !/\s/.test(line) &&
    /^[^@/]+\.[^@/]+$/.test(line) &&
    !/^https?:\/\//i.test(line)
  );
}

/**
 * Bluesky's external link card is a `role="link"` anchor that wraps the
 * preview title, optional description, site domain and optional image. The
 * client copies the title to aria-label. Anchors inside the post text are
 * inline links, and anchors inside a quote wrapper belong to the quoted post,
 * so neither is the outer post's card.
 */
function linkCardOf(element: HTMLElement): { outboundUrl: string; linkPreview?: LinkPreview } | undefined {
  const quoteWrapper = quoteWrapperOf(element);
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (anchor.closest(ITEM_SELECTOR) !== element) continue;
    if (anchor.closest('[data-testid="postText"]')) continue;
    if (quoteWrapper && quoteWrapper.contains(anchor)) continue;

    let url: URL;
    try {
      url = new URL(anchor.getAttribute("href") ?? "", location.href);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    if (/(?:^|\.)bsky\.app$/i.test(url.hostname)) continue;
    const outboundUrl = url.href;

    const lines: string[] = [];
    for (const node of Array.from(anchor.querySelectorAll<HTMLElement>("*"))) {
      if (node.children.length > 0) continue;
      const text = normalizeWhitespace(node.textContent ?? "");
      if (text) lines.push(text);
    }
    const ariaLabel = normalizeWhitespace(anchor.getAttribute("aria-label") ?? "");
    // When an accessible label wraps the visible title in an action phrase
    // ("Open link: …", in any language), the visible leaf is the stable
    // source. Otherwise the label is normally the title itself.
    const visibleTitle = lines
      .filter((line) => line.length >= 4 && ariaLabel.includes(line))
      .sort((a, b) => b.length - a.length)[0];
    let title = visibleTitle
      ? visibleTitle.slice(0, MAX_PREVIEW_TITLE)
      : ariaLabel && !/^open link\b/i.test(ariaLabel)
        ? ariaLabel.slice(0, MAX_PREVIEW_TITLE)
        : "";
    let siteName: string | undefined;
    const rest: string[] = [];
    for (const line of lines) {
      if (title && line === title) continue;
      if (!siteName && looksLikeSiteName(line)) {
        siteName = line.slice(0, MAX_PREVIEW_SITE_NAME);
        continue;
      }
      rest.push(line);
    }
    if (!title) title = rest.shift()?.slice(0, MAX_PREVIEW_TITLE) ?? "";
    const description =
      rest.join("\n").trim().slice(0, MAX_PREVIEW_DESCRIPTION) || undefined;
    siteName = siteName ?? (url.hostname.replace(/^www\./, "") || undefined);
    const image =
      safeHttpUrl(anchor.querySelector<HTMLImageElement>("img[src]")?.getAttribute("src") ?? "") ??
      undefined;

    const linkPreview: LinkPreview = {
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(siteName ? { siteName } : {}),
      ...(image ? { image } : {}),
    };
    return Object.keys(linkPreview).length > 0
      ? { outboundUrl, linkPreview }
      : { outboundUrl };
  }
  return undefined;
}

export { MAX_PREVIEW_TITLE, MAX_PREVIEW_DESCRIPTION, MAX_PREVIEW_SITE_NAME, looksLikeSiteName, linkCardOf };
