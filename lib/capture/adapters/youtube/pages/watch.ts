import { buildDraft, sourceContext, statsFromVisible } from "../../../adapter";
import { normalizeWhitespace } from "../../../../text";
import type { PostDraft } from "../../../../types";
import { withChannelId, withPlayerAuthor } from "../cards";
import { attachFollowers, watchCommentCount, watchFollowerLabel, watchReactions, watchViewCount } from "../counts";
import { descriptionFromDom, playerDescription } from "../description";
import { watchDuration } from "../duration";
import { contentLanguage } from "../language";
import { WATCH_COMMENT_POLL_ATTEMPTS, WATCH_COMMENT_POLL_MS } from "../shorts";
import { watchMedia } from "../media";
import { dateLabelOf, playerForVideo, playerViews, publishedAtOf, stringField, surfaceOf, watchPermalink } from "../player";
import { ageLabel } from "../time";
import { watchAuthor, watchAuthorAvatar, watchAuthorVerified } from "../watch";
import { extractYoutubeCard } from "./card";

/**
 * Contract row `youtube.watch` — the `ytd-watch-metadata` block of a watch
 * page. A watch page also carries a recommendation rail; those sibling cards
 * are the same card shapes as every other feed, so delegate them to the
 * shared card extractor with the `watch` page type (their context surface is
 * `post` because `surfaceOf(location.href)` governs `sourceContext`).
 */
export function extractYoutubeWatch(element: HTMLElement): PostDraft | null {
  if (!element.matches("ytd-watch-metadata")) return extractYoutubeCard(element, "watch");
  const surface = surfaceOf(location.href);
  const info = watchPermalink();
  if (!info) return null;
  const player = playerForVideo(element.ownerDocument, info.externalId);
  // The visible h1 is the rendered title. If lazy rendering has not mounted it
  // yet, the player response carries the same title without the
  // " - YouTube" document-title suffix; document.title is only the last resort.
  const domTitle = element.querySelector<HTMLElement>("#title h1 yt-formatted-string, h1 yt-formatted-string, h1")
    ?.textContent;
  const title = normalizeWhitespace(domTitle || stringField(player?.videoDetails?.title) || document.title);
  if (!title) return null;

  let author = watchAuthor(element);
  author = withChannelId(author, element, stringField(player?.videoDetails?.channelId));
  author = withPlayerAuthor(author, player);
  author = attachFollowers(author, watchFollowerLabel(element));
  const avatar = author.avatar ?? watchAuthorAvatar(element);
  const verified = author.verified === true || watchAuthorVerified(element);
  if (avatar || verified) {
    author = {
      ...author,
      ...(avatar ? { avatar } : {}),
      ...(verified ? { verified: true } : {}),
    };
  }

  const age = ageLabel(element);
  let label = age.label;
  let at = age.at;
  const dateLabel = dateLabelOf(element);
  if (dateLabel) label = dateLabel;
  const published = publishedAtOf(player, dateLabel);
  if (published !== null) at = published;

  const visibleStats = statsFromVisible(element, {
    textSelectors: ["#metadata-line span", ".inline-metadata-item", ".view-count"],
  });
  // View labels are locale-bound. Use the matching player response or the
  // structural counter (`#view-count`'s numeric-leading aria-label) only; the
  // generic visible-label scan must not invent or override watch views.
  if (visibleStats) delete visibleStats.views;
  const views = playerViews(player) ?? watchViewCount(element);
  const reactions = watchReactions(element, player);
  const comments = watchCommentCount(element.ownerDocument);
  const mergedStats = {
    ...(visibleStats ?? {}),
    ...(views !== undefined ? { views } : {}),
    ...(reactions !== undefined ? { reactions } : {}),
    ...(comments !== undefined ? { comments } : {}),
  };
  const stats = Object.keys(mergedStats).length > 0 ? mergedStats : undefined;

  return buildDraft({
    platform: "youtube",
    element,
    permalink: info,
    author,
    text: title,
    media: watchMedia(element, player, info.externalId),
    context: sourceContext(surface, "YouTube", location.href),
    postedLabel: label,
    postedAt: at,
    stats,
    description: playerDescription(player) ?? descriptionFromDom(element),
    durationSec: watchDuration(element, player),
    lang: contentLanguage(player),
  });
}

/**
 * The watch page renders its comments header lazily, after the dwell capture
 * has already read the stats. Wait (bounded) for the header, then re-read the
 * watch metadata so the row gains the count the page shows.
 */
export async function enrichYoutubeWatch(draft: PostDraft, element: HTMLElement): Promise<PostDraft | null> {
  if (!element.matches("ytd-watch-metadata")) return null;
  if (draft.stats?.comments !== undefined) return null;
  for (let attempt = 0; attempt < WATCH_COMMENT_POLL_ATTEMPTS; attempt += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, WATCH_COMMENT_POLL_MS));
    if (!element.isConnected) return null;
    if (watchCommentCount(element.ownerDocument) === undefined) continue;
    const better = extractYoutubeWatch(element);
    if (!better || better.externalId !== draft.externalId) return null;
    return better;
  }
  return null;
}
