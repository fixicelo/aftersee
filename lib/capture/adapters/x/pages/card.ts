import { buildDraft, excludeMedia, mediaScoped, pickPermalink, sourceContext } from "../../../adapter";
import { MAX_MEDIA_PER_POST } from "../../../../validate";
import type { Author, PostDraft, Surface } from "../../../../types";
import { authorFor } from "../author";
import { applyXGraphqlRecord, xGraphqlRecord } from "../graphql";
import { hasVideo, normalizeVideoThumbKind } from "../media";
import { quoteOwnerSelector, quotedFrom } from "../quote";
import {
  editedFrom,
  hasTranslationMarker,
  hiddenOriginalText,
  ownStatus,
  postedFrom,
  statusPermalink,
  stripPlayerChrome,
  translatedFromLabel,
  xAdSignals,
} from "../shared";
import { statsOf } from "../stats";
import { articlePreview, bodyText, followersFrom } from "../text";

/** The opened status post whose conversation this page lists. */
export interface XConversation {
  id: string;
  /** Handle of the opened post's author, read from the URL or the focal card. */
  handle?: string;
}

export interface XCardOptions {
  /** The page's contract surface: what PostContext.surface records. */
  surface: Surface;
  /** Only the post page passes this; feed pages never mark conversation replies. */
  conversation?: XConversation | null;
  /** Stored page URL; defaults to location without the photo/video overlay suffix. */
  sourceUrl?: string;
}

/** The current page URL, dropping an overlay's /photo/N or /video/N suffix. */
export function xSourceUrl(href: string = location.href): string {
  try {
    const current = new URL(href);
    current.pathname = current.pathname.replace(/\/(?:photo|video)\/\d+\/?$/, "");
    return current.href;
  } catch {
    // Keep the raw location for an unparseable URL.
    return href;
  }
}

/**
 * Shared card reader. The page files under pages/ own URL classification and
 * pass in the context only that page has: a profile passes surface "profile"
 * (the header follower count is read only there), a status page passes the
 * opened conversation so replies below it are marked, and every other page
 * passes just its contract surface.
 */
export function extractXCard(element: HTMLElement, options: XCardOptions): PostDraft | null {
  const status = ownStatus(element);
  const surface = options.surface;
  // A status view lists the opened post plus the replies below it. Any
  // article that is not the opened post is a conversation reply: it is
  // captured as soon as it is visible and marked so the library can fold
  // it by default. Feed-form posts (and feed-form replies) keep the normal
  // protagonist record.
  const conversationId = options.conversation?.id ?? null;
  const conversationReply =
    conversationId !== null && status !== null && status.externalId !== conversationId;
  const conversationHandle = conversationReply ? options.conversation?.handle : undefined;
  // The own-status link is authoritative. Fall back to the shared picker
  // only for alternate markup without a parseable anchor; its URL is
  // canonicalized too so tracking/query variants never become the permalink.
  const fallback = pickPermalink(element, "x")?.info ?? null;
  const permalinkValue = status
    ? statusPermalink(status)
    : fallback
      ? { ...fallback, observedUrl: fallback.canonicalUrl }
      : null;
  const baseAuthor = authorFor(element, status);
  const author: Author = {
    ...baseAuthor,
    ...followersFrom(element, baseAuthor.handle, surface),
  };
  const posted = postedFrom(element, status);
  const quoted = quotedFrom(element);
  const quoteNode = quoted?.node ?? null;
  const body = bodyText(element, author, quoteNode);
  const text = body.text;
  const translatedFrom = translatedFromLabel(element, quoteNode);
  // Only trust a hidden original when X is actually showing a translation
  // marker: hidden templates/drafts must never become sourceText.
  const translatedShown = hasTranslationMarker(element, quoteNode);
  const source = translatedShown
    ? hiddenOriginalText(element, author, quoteNode)
    : null;
  const sourceText = source ? stripPlayerChrome(source.text) : undefined;
  // Quote cards can be captured as their own post; keep the referenced
  // card's images out of the outer gallery either way.
  // 14-20 photo galleries are common on X; the shared default of 12 silently
  // cut them off. Spend the schema's full per-post budget (24).
  const scoped = normalizeVideoThumbKind(
    mediaScoped(element, (quoted && quoteOwnerSelector(quoted.node)) || "article", MAX_MEDIA_PER_POST),
  );
  const media = quoted ? excludeMedia(scoped, quoted.media) : scoped;

  // Promoted cards often have no permalink; flagging them is enough, they
  // still show up in the timeline with their ad badge.
  if (!permalinkValue && !status && text.replace(/\s+/g, "").length < 12 && media.length === 0) return null;

  const article = articlePreview(element, quoteNode);
  // A photo/video overlay adds `/photo/N` (or `/video/N`) to the status URL.
  // Store the canonical status page as the capture source.
  const sourceUrl = options.sourceUrl ?? xSourceUrl();
  const draft = buildDraft({
    platform: "x",
    element,
    permalink: permalinkValue,
    author,
    text,
    media,
    context: sourceContext(surface, undefined, sourceUrl),
    postedAt: posted.at,
    postedLabel: posted.label,
    lang: body.lang,
    description: article?.summary,
    articleTitle: article?.title,
    edited: editedFrom(element, status, quoteNode),
    translatedFrom,
    sourceText,
    stats: statsOf(element),
    quoted: quoted?.ref ?? null,
    ...(conversationReply && conversationId
      ? {
          replyToId: conversationId,
          ...(conversationHandle ? { replyTo: [conversationHandle] } : {}),
        }
      : {}),
    kind: hasVideo(element, quoted?.node ?? null) ? "video" : undefined,
    adSignals: xAdSignals(element, status, posted),
  });
  if (!draft) return null;
  const structured = xGraphqlRecord(draft.externalId);
  return structured
    ? applyXGraphqlRecord(draft, structured, {
        translated: Boolean(translatedFrom || sourceText || translatedShown),
      })
    : draft;
}
