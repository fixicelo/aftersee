import { buildDraft, pickAuthor, pickPermalink, sourceContext, statsFromVisible } from "../../../adapter";
import { parsePermalink } from "../../../../canonical";
import { normalizeWhitespace } from "../../../../text";
import type { PostDraft } from "../../../../types";
import { cardTitle, isMixCard, lockupAuthor, lockupViews, metadataLineViews, pageChannelAuthor, withChannelId } from "../cards";
import { attachFollowers, channelFollowerLabel, sameChannel } from "../counts";
import { cardDuration } from "../duration";
import { thumbnails } from "../media";
import { shortsStats } from "../shorts";
import { ageLabel } from "../time";
import { surfaceOf } from "../player";
import type { YoutubePageType } from "./page-type";

/**
 * The one card extractor every YouTube page type shares. Each page module
 * (`home`, `subscriptions`, `search`, `channel`, `shorts`, and the watch
 * page's sidebar) delegates its cards here with its own page type, so the
 * page-specific bits live in the page files and the DOM reading stays here.
 *
 * Differences per page type are deliberately limited to what the page shows:
 * channel cards may borrow the page header author/follower count, and Shorts
 * cards read their counts from the reel action controls.
 */
/**
 * Normalize the browser tab title back to the video title. Notifications can
 * prefix it with "(3) "; YouTube appends " - YouTube" to the real title.
 */
export function youtubeDocumentTitle(): string {
  return normalizeWhitespace(document.title || "")
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/\s+-\s+YouTube\s*$/i, "")
    .trim();
}

/**
 * A Shorts reel player is recycled in place while the next reel loads. Its
 * permalink can already name the next short while the heading and channel are
 * still the previous one (or the reverse). Only accept the card when the
 * permalink id matches the current URL and the visible heading matches the
 * current document title; YouTube keeps the latter in step with the player.
 * A null result is transient: the engine retries while the card stays visible.
 */
export function youtubeShortsCardMatchesPage(info: { externalId: string }, title: string): boolean {
  const current = parsePermalink(location.href, "youtube");
  if (!current || current.externalId !== info.externalId) return false;
  const pageTitle = youtubeDocumentTitle();
  // Before the first navigation YouTube may still have the bare site title
  // ("YouTube") or none at all; the permalink identity check above still holds.
  return pageTitle.length === 0 || normalizeWhitespace(title) === pageTitle;
}

export function extractYoutubeCard(element: HTMLElement, page: YoutubePageType): PostDraft | null {
  if (isMixCard(element)) return null;
  const surface = surfaceOf(location.href);
  const info = pickPermalink(element, "youtube", { preferHeader: false })?.info ?? null;
  if (!info) return null;
  const title = cardTitle(element);
  if (!title) return null;
  if (
    page === "shorts" &&
    element.matches("ytd-reel-video-renderer, ytd-reel-video-renderer-cow") &&
    !youtubeShortsCardMatchesPage(info, title)
  ) {
    return null;
  }

  let author = pickAuthor(element, "youtube", [
    "ytd-channel-name a",
    "#channel-name a",
    'a[href^="/@"]',
    'a[href^="/channel/"]',
    'a[href^="/c/"]',
  ]);
  if (author.name === "Unknown") {
    author = lockupAuthor(element) ?? (page === "channel" ? (pageChannelAuthor() ?? author) : author);
  }
  author = withChannelId(author, element);
  if (page === "channel" && sameChannel(author, pageChannelAuthor())) {
    author = attachFollowers(author, channelFollowerLabel());
  }

  const age = ageLabel(element);
  const visibleStats =
    page === "shorts"
      ? shortsStats(element)
      : statsFromVisible(element, {
          textSelectors: [
            "#metadata-line span",
            ".inline-metadata-item",
            ".view-count",
            "[class*='MetadataSubhead']",
          ],
        });
  const views = lockupViews(element) ?? metadataLineViews(element);
  const mergedStats = {
    ...(visibleStats ?? {}),
    ...(views !== undefined ? { views } : {}),
  };
  const stats = Object.keys(mergedStats).length > 0 ? mergedStats : undefined;

  return buildDraft({
    platform: "youtube",
    element,
    permalink: info,
    author,
    text: title,
    media: thumbnails(element, info.externalId),
    context: sourceContext(surface, "YouTube", location.href),
    postedLabel: age.label,
    postedAt: age.at,
    stats,
    durationSec: cardDuration(element),
  });
}
