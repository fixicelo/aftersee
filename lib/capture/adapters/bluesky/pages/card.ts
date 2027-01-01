import {
  buildDraft,
  excludeMedia,
  mediaScoped,
  sourceContext,
  statsFromVisible,
} from "../../../adapter";
import type { PostDraft, Surface } from "../../../../types";
import { authorOf, followersOf } from "../author";
import { linkCardOf } from "../preview";
import { handleFromAria, ownerPermalink } from "../shared";
import { editedOf, langOf, postTextOf, withoutQuotedLines } from "../text";
import { quotedFrom, quoteTextWithFallback } from "../quoted";
import { structuredPostText } from "../jsonld";
import { applyMediaFixes, ownVideoDuration } from "../media";
import { ownRepostCount, ownTestIdCount } from "../stats";
import { postedOf } from "../time";

export const BLUESKY_ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';

/**
 * Shared card reader for every Bluesky page type. The page module supplies the
 * page's context surface; the DOM reading itself is the same on each page.
 */
export function extractBlueskyCard(
  element: HTMLElement,
  page: { surface: Surface },
): PostDraft | null {
  const info = ownerPermalink(element);
  if (!info) return null;
  const handle =
    decodeURIComponent(info.canonicalUrl.split("/profile/")[1]?.split("/")[0] ?? "") ||
    handleFromAria(element) ||
    "";
  const author = authorOf(element, handle);
  const followers = followersOf(element, handle);
  if (followers) Object.assign(author, followers);
  const quoted = quotedFrom(element, info);
  const body = postTextOf(element, author.name);
  const fullBody = quoteTextWithFallback(body, structuredPostText(info));
  const text = quoted ? withoutQuotedLines(fullBody, quoted.text, quoted.ref.author.name) : fullBody;
  const scoped = applyMediaFixes(mediaScoped(element, BLUESKY_ITEM_SELECTOR), element);
  const media = quoted ? excludeMedia(scoped, quoted.media) : scoped;
  // A card can be media-only (empty text but a visible image); buildDraft
  // accepts it because the post permalink is present.
  if (!text.trim() && media.length === 0) return null;
  const posted = postedOf(element);
  const baseStats = statsFromVisible(element, { ownerSelector: BLUESKY_ITEM_SELECTOR });
  const repostCount = ownRepostCount(element);
  const likeCount = ownTestIdCount(element, "likeCount");
  const replyCount = ownTestIdCount(element, "replyBtn");
  const structuralStats: { reactions?: number; comments?: number; reposts?: number } = {
    ...(likeCount !== undefined ? { reactions: likeCount } : {}),
    ...(replyCount !== undefined ? { comments: replyCount } : {}),
    ...(repostCount !== undefined ? { reposts: repostCount } : {}),
  };
  const stats =
    Object.keys(structuralStats).length > 0
      ? { ...(baseStats ?? {}), ...structuralStats }
      : baseStats;
  const card = linkCardOf(element);

  return buildDraft({
    platform: "bluesky",
    element,
    permalink: info,
    author,
    text,
    media,
    context: sourceContext(page.surface, "Bluesky", location.href),
    postedLabel: posted.label,
    postedAt: posted.at,
    stats,
    quoted: quoted?.ref ?? null,
    durationSec: ownVideoDuration(element, quoted),
    outboundUrl: card?.outboundUrl,
    linkPreview: card?.linkPreview,
    lang: langOf(element),
    edited: editedOf(element) || undefined,
  });
}
