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
import type { BlueskyQuote } from "./quote";
import { quoteWrapperAuthor, quoteWrapperHandle, quoteWrapperOf, quoteWrapperPosted, quoteWrapperText } from "./quote";
import { authorOf } from "./author";
import { postTextOf } from "./text";
import { ownerPermalink, quoteNodeOf } from "./shared";
import { applyMediaFixes } from "./media";
import { postedOf } from "./time";
import { structuredSharedQuote } from "./jsonld";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

/**
 * Real DOM quote text always wins. Only an empty body or a clamped preview
 * (a truncated prefix, usually with an ellipsis) yields to the structured
 * sharedContent text.
 */
function quoteTextWithFallback(domText: string, structuredText?: string): string {
  const structured = normalizeWhitespace(structuredText ?? "");
  if (!structured) return domText;
  const dom = normalizeWhitespace(domText);
  if (!dom || dom === structured) return dom ? domText : structured;
  const preview = dom.replace(/(?:\s*(?:\.{3}|…))+\s*$/, "").trim();
  if (!preview) return structured;
  if (preview.length < structured.length && structured.startsWith(preview)) return structured;
  if (dom !== preview && preview === structured) return structured;
  return domText;
}

function quotedFrom(element: HTMLElement, outerInfo: Permalink): BlueskyQuote | null {
  const nested = quoteNodeOf(element);
  // The nested-feed-item shape is still what older clients and quoted thread
  // continuations use. Only fall back to the wrapper shape when there is no
  // nested item, so existing thread behaviour is untouched.
  const wrapper = !nested ? quoteWrapperOf(element) : null;
  const node = nested ?? wrapper;
  if (!node) return null;
  const shared = structuredSharedQuote(outerInfo);
  const info = ownerPermalink(node);
  const media = nested
    ? applyMediaFixes(extractMediaScoped(node, { ownerSelector: ITEM_SELECTOR, limit: 6 }), node)
    : applyMediaFixes(
        extractMediaScoped(node, {
          limit: 6,
          // The wrapper's media live in the ancestor item, so filter out
          // nested feed items by hand instead of by `ownerSelector`.
          filterElement: (candidate) => candidate.closest(ITEM_SELECTOR) === element,
        }),
        element,
      );
  if (info) {
    const handle = decodeURIComponent(info.canonicalUrl.split("/profile/")[1]?.split("/")[0] ?? "");
    const author = nested ? authorOf(node, handle) : authorOf(element, handle, node);
    // Quote embeds sometimes drop the plain text node, so fall back to prose.
    const text = quoteTextWithFallback(postTextOf(node, author.name), shared?.text);
    const posted = nested ? postedOf(node) : postedOf(element, node);
    return {
      node,
      ref: makeQuoted({
        platform: "bluesky",
        externalId: info.externalId,
        url: info.canonicalUrl,
        author,
        text,
        media,
        postedAt: posted.at,
        postedLabel: posted.label,
      }),
      media,
      text,
    };
  }
  // Anchor-less wrapper: there is no canonical post URL/rkey in the DOM; the
  // aria-label gives the quoted handle and the tooltip the exact timestamp.
  const handle = quoteWrapperHandle(node);
  if (!handle) return null;
  const author = quoteWrapperAuthor(node, handle);
  const text = quoteTextWithFallback(
    quoteWrapperText(node, author.name, handle),
    shared?.text,
  );
  const posted = quoteWrapperPosted(node);
  return {
    node,
    ref: makeQuoted({
      platform: "bluesky",
      ...(shared ? { externalId: shared.externalId, url: shared.url } : {}),
      author,
      text,
      media,
      postedAt: posted.at,
      postedLabel: posted.label,
    }),
    media,
    text,
  };
}

export { quotedFrom, quoteTextWithFallback };
