import { buildDraft, genericText, pickPermalink, sourceContext } from "../../../adapter";
import { normalizeWhitespace } from "../../../../text";
import { isPlatformGeneratedAlt } from "../../../alt-text";
import { parsePermalink, type Permalink } from "../../../../canonical";
import { firstPoster } from "../../../../media";
import type { Author, PostDraft, Surface } from "../../../../types";
import {
  MESSAGE_SELECTOR,
  applyFbFollowers,
  cleanFallbackText,
  facebookAuthor,
  fbAudience,
  fbCreationTime,
  fbDurationSec,
  fbEdited,
  fbGroupSourceUrl,
  fbLangTag,
  fbOutboundUrl,
  fbPlausibleAuthor,
  fbPostedLabel,
  fbStats,
  fbVerifiedAuthor,
  isInsideComment,
  pageTitle,
} from "../shared";
import { REEL_ANCHOR, REEL_BY, fbAdSignals, fbMedia, isInsidePostDialog, reelCaption } from "../reels";
import { fbDataVideoIdPermalink } from "../profile";
import { fbBridgePermalink } from "../permalink-bridge";

/**
 * Facebook's shared card extraction core.
 *
 * Every page type under `pages/` owns its dispatcher decision (URL → page) and
 * the page-level differences (surface label, where the permalink comes from,
 * whether this is the Reels viewer or the photo stage). This module holds the
 * DOM reading that is common to all of them — one post card at a time.
 */
export interface FacebookCardPage {
  surface: Surface;
  /**
   * Permalink taken from the address bar when the page itself is that card's
   * permalink (Reel watch, photo permalink). When omitted, only a visible post
   * dialog supplies the address-bar URL (the historical default).
   */
  selfPermalink?: Permalink | null;
  /** The Reels watch viewer: caption block, poster fallback, no action-bar stats. */
  reelViewer?: boolean;
  /**
   * The Watch video page (`/watch/?v=…` / `/<page>/videos/<id>/`): the video
   * block carries its caption as a `[dir="auto"]` block rather than a message
   * container; prefer the longest non-comment caption when there is no message.
   */
  watchCaption?: boolean;
  /** Dedicated /photo/ permalink: read the stage photo from [role="main"] when the card lacks it. */
  photoStageFallback?: boolean;
}

export function facebookCardDraft(element: HTMLElement, page: FacebookCardPage): PostDraft | null {
  const { surface } = page;
  const selfPermalink =
    page.selfPermalink !== undefined
      ? page.selfPermalink
      : isInsidePostDialog(element)
        ? parsePermalink(location.href, "facebook")
        : null;
  const cardPermalink = pickPermalink(element, "facebook", { preferHeader: true })?.info ?? null;
  // A feed card's story-ring link is not the post's permalink. Stories have
  // their own viewer path (pages/story-viewer.ts); a card stays link-less or
  // keeps its own photo/post link instead of borrowing a /stories/ URL.
  const usableCardPermalink = cardPermalink?.kind === "story" ? null : cardPermalink;
  // current-year feed cards no longer link to their own post: the permalink survives
  // only in the React fiber props (`memoizedProps`). The main-world bridge
  // (permalink-bridge.ts) resolves it for this exact card on request.
  //
  // A /photo/?fbid=… anchor is only a fallback for a post with a caption: a
  // genuine shared post (live /hashtag/exampleorg) contains such a photo anchor
  // from its embedded story, while its canonical permalink is the outer
  // /examplegroup/posts/pfbid… URL the fiber's permalink_url names. So the
  // bridge is consulted when there is no anchor or only a photo anchor; a
  // real post/reel anchor still wins and the bridge stays unrequested.
  const bridgedPermalink =
    selfPermalink || (usableCardPermalink && usableCardPermalink.kind !== "photo")
      ? null
      : fbBridgePermalink(element);
  const dataVideoPermalink =
    selfPermalink || bridgedPermalink || usableCardPermalink
      ? null
      : fbDataVideoIdPermalink(element);
  const permalink = selfPermalink ?? bridgedPermalink ?? usableCardPermalink ?? dataVideoPermalink;

  // On a group page the heading is usually the author, not the group. The
  // group name is the page title ("Example Group | Facebook"), and it is
  // what the drawer should show as the venue.
  const heading = element.querySelector<HTMLAnchorElement>(
    'h1 a[role="link"], h2 a[role="link"], h3 a[role="link"], h4 a[role="link"], h1 a, h2 a, h3 a, h4 a',
  );
  const headingName = normalizeWhitespace(heading?.innerText || heading?.textContent || "") || undefined;
  const sourceName = surface === "group" ? pageTitle() ?? headingName : headingName;

  let author: Author = facebookAuthor(element) ?? { name: "Unknown" };
  // A group name is not an author; only fall back on pages/profiles.
  if (author.name === "Unknown" && surface !== "group" && sourceName && fbPlausibleAuthor(sourceName)) {
    author = { name: sourceName };
  }
  // Cover-only reel tiles hide the author in the link's accessible name
  // ("Reel by Example Channel"); the anchor itself has no text.
  if (author.name === "Unknown") {
    const reelAnchor = element.querySelector<HTMLElement>(REEL_ANCHOR);
    const name = (reelAnchor?.getAttribute("aria-label") ?? "").match(REEL_BY)?.[1]?.trim();
    if (name && fbPlausibleAuthor(name)) author = { name };
  }
  if (fbVerifiedAuthor(element, author.name)) author = { ...author, verified: true };

  applyFbFollowers(element, author);

  const message = element.querySelector<HTMLElement>(MESSAGE_SELECTOR);
  const caption = page.reelViewer
    ? reelCaption(element)
    : page.watchCaption && !message
      ? // Comments are `[dir="auto"]` too; a long comment must not become the
        // video caption. Use the reel caption picker with comment units skipped.
        reelCaption(element, (node) => isInsideComment(node, element))?.replace(/\s*(?:…|\.{3})\s*$/, "").trim()
      : undefined;
  // A message-less card can still carry a real caption in its text nodes
  // (image-first posts, group photo albums). Remember that it was a caption
  // rather than the later alt-text/neutral placeholder so a canonical photo
  // permalink can be promoted to kind "post" like a message container does.
  const fallbackText = caption || message ? "" : cleanFallbackText(genericText(element, author.name));
  const hasFallbackCaption = !caption && !message && normalizeWhitespace(fallbackText).length >= 2;
  let text =
    caption ??
    (message
      ? normalizeWhitespace(message.innerText || message.textContent || "")
      : fallbackText);

  const poster = page.reelViewer ? firstPoster(element) : null;
  let media = poster ? [poster] : fbMedia(element);
  // A dedicated /photo/?fbid=… permalink renders the
  // photo in the main stage (`[role="main"]`) while the caption, author and
  // stats sit in the sibling complementary column. The tracked root is
  // derived from that column's story-ring anchor, so it cannot contain the
  // photo; read the stage as a photo-permalink-only fallback.
  if (media.length === 0 && page.photoStageFallback) {
    const stage = document.querySelector<HTMLElement>('[role="main"]');
    if (stage) media = fbMedia(stage);
  }
  // Photo-first Facebook cards put the words inside the image, expose no
  // message container and may have no /photo or /posts link. buildDraft
  // drops a link-less draft shorter than two characters, so keep the photo
  // with the image's alt text (or an honest neutral label) instead of losing
  // the whole post.
  if (!page.reelViewer && normalizeWhitespace(text).length < 2 && media.length > 0) {
    const alts = media
      .map((item) => normalizeWhitespace(item.alt ?? ""))
      .filter((alt) => alt.length >= 2 && !isPlatformGeneratedAlt(alt));
    text = alts.join(" ") || "Photo post";
  }
  const posted = fbPostedLabel(element);
  const creationTime = fbCreationTime(element);
  const postedAt = creationTime ?? posted.at;
  const lang = fbLangTag(message, element);
  const edited = fbEdited(element, posted.label);
  const audience = fbAudience(element);
  // A `post` permalink can still carry a video (the current-year feed renders a
  // <video> plus a "Video player" group even when the URL is /posts/…).
  const hasVideo =
    !page.reelViewer &&
    (permalink?.kind !== "reel" || dataVideoPermalink !== null || bridgedPermalink !== null) &&
    !!element.querySelector("video, [aria-label='Video player']");
  const durationSec = hasVideo ? fbDurationSec(element) : undefined;

  const draft = buildDraft({
    platform: "facebook",
    element,
    permalink,
    author,
    text,
    media,
    // The /reel/ URL recovered from data-video-id must not change what a
    // feed card has always been called: a video post (unlike the dedicated
    // Reels viewer, where kind is "reel").
    kind: hasVideo || dataVideoPermalink ? "video" : undefined,
    durationSec,
    outboundUrl: fbOutboundUrl(element),
    context: sourceContext(
      surface,
      sourceName ?? (surface === "profile" ? pageTitle() : undefined),
      surface === "group" ? fbGroupSourceUrl(element) : undefined,
    ),
    postedAt,
    postedLabel: posted.label,
    stats: page.reelViewer ? undefined : fbStats(element),
    lang,
    edited: edited || undefined,
    audience,
    adSignals: fbAdSignals(element),
  });

  if (!draft) return null;
  // Group posts often expose only a photo permalink. If the card has real
  // caption text it is a post that happens to include an image. A caption
  // recovered from the fallback text nodes counts too, but only for a
  // canonical photo permalink: a content-derived card's kind keeps being
  // inferred from its media (existing behaviour).
  if (
    draft.kind === "photo" &&
    (message || (hasFallbackCaption && draft.idQuality === "canonical"))
  ) {
    return { ...draft, kind: "post" };
  }
  return draft;
}
