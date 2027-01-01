import { buildDraft, excludeMedia, mediaScoped, sourceContext } from "../../../adapter";
import type { PostDraft } from "../../../../types";
import { statsOf } from "../stats";
import { adOutbound, adRootFor, adText, adTitle, isAdElement, looksLikeAdCard } from "../ads";
import { AD_LABEL, ITEM_SELECTOR, attr } from "../shared";
import { adAuthor, authorFor } from "../author";
import { createdDate, editedOf } from "../time";
import { cardTitle, flagOf, flairOf, postText } from "../text";
import { crosspostOf } from "../quote";
import { cleanSourceUrl, outboundOf, ownPermalink, subredditFromPath } from "../links";
import type { RedditPage } from "./page-type";

/**
 * Shared Reddit card extraction (shreddit-post / promoted cards). Every page
 * type extractor under `pages/` delegates to this module; the per-page module
 * owns the page dispatch and any page-specific handling.
 */
export function extractRedditCard(element: HTMLElement, page: RedditPage): PostDraft | null {
  const here = page.url;
  const ad = isAdElement(element);
  const permalink = ownPermalink(element);
  const author = ad ? adAuthor(element) : authorFor(element);
  const created = createdDate(attr(element, "created-timestamp"));
  const crosspost = ad ? null : crosspostOf(element);
  const scoped = mediaScoped(element, crosspost ? ITEM_SELECTOR : undefined);
  const media = crosspost ? excludeMedia(scoped, crosspost.media) : scoped;
  let title = cardTitle(element);
  if (!title && ad) title = adTitle(element) || "Sponsored post";

  if (!permalink && !title) return null;

  const subreddit =
    attr(element, "subreddit-prefixed-name") ||
    attr(element, "subreddit") ||
    (ad ? subredditFromPath(here.pathname) : "");
  const edited = ad ? false : editedOf(element);
  const flair = ad ? undefined : flairOf(element);
  const draft = buildDraft({
    platform: "reddit",
    element,
    permalink,
    author,
    text: ad ? adText(element, title) : postText(element, title),
    media,
    context: sourceContext(page.surface, subreddit || undefined, cleanSourceUrl(here.href)),
    postedAt: created.postedAt,
    postedLabel: created.postedLabel,
    stats: statsOf(element),
    edited,
    lang: attr(element, "post-language") || undefined,
    flair,
    nsfw: flagOf(element, "nsfw"),
    spoiler: flagOf(element, "spoiler"),
    outboundUrl: ad ? adOutbound(element) : outboundOf(element),
    quoted: crosspost?.ref ?? null,
  });
  if (draft && ad) {
    return {
      ...draft,
      isAd: true,
      adSignals: draft.adSignals?.length ? draft.adSignals : ["Ad label"],
      context: { ...draft.context, sponsored: true },
    };
  }
  return draft;
}
