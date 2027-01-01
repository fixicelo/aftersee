import { buildDraft, sourceContext } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { Author, PostDraft, PostStats } from "../../../types";
import { chooseIgCaption, igAudio, igCaption, igCaptionTranslationState, igCoauthors, isIgChromeText } from "./caption";
import { igExploreMetaFor, igExploreMetaFromEmbed, withIgExploreMeta, withIgVideoPoster } from "./explore";
import { currentPostRef, igAdSignals, igAuthor, pickIgPost } from "./author";
import { igHasVideo, igOwnMedia, igRememberVideoPoster, preferIgPoster, statsOf, withIgPoster } from "./stats";
import { applyIgFollowers, igCaptionEdited, igEdited, igLangTag, igPosted } from "./time";
import { igSurface } from "./surface";

export interface IgCardOptions {
  /**
   * The element is a whole-tile anchor on a tile-grid page (Explore, profile
   * or Saved): the tile's icon badge text ("Reel", "Carousel") is not a
   * caption and the tile may be kept without an author/caption in the DOM.
   */
  tile?: boolean;
  /**
   * The owner of a profile grid (`/<handle>/`). Profile tiles often arrive as
   * bare anchors with no header or byline; the owner named in the URL is still
   * authoritative for those posts. Only used when the card itself shows no
   * author, so a visible different collaborator/author is never overwritten.
   */
  pageAuthor?: Author;
}

/**
 * The Instagram post-card extractor shared by the page readers. Page routing
 * and item discovery live in `./pages/<type>.ts`; everything about reading a
 * single card (permalink, author, caption, media, stats, context) is here.
 */
export function extractIgCard(element: HTMLElement, options: IgCardOptions = {}): PostDraft | null {
  // Never emit a comment permalink as the post: pick the post's own
  // `/p/<code>/`, `/reel/<code>/` or `/tv/<code>/` (or derive it from the
  // current path).
  const permalink = pickIgPost(element);
  // An Explore tile's only text is its icon badge ("Reel", "Carousel"): the
  // whole-tile anchor is a real post link, not a navigation shell.
  const exploreTile = Boolean(options.tile) && element.matches("a[href]");
  const ownCode = permalink?.externalId ?? currentPostRef()?.code ?? null;
  const hasVideo = igHasVideo(element);
  // Also remember the thumbnail when an extract happens while it is still
  // present: a later retry after the poster vanished must keep the cover.
  if (hasVideo) igRememberVideoPoster(element);
  // The logged-in page embeds the full media object for its loaded posts
  // (photos, videos, Explore tiles and feed cards alike: author, caption,
  // taken_at, counts, poster) in the JSON payload. The lookup is keyed by this
  // card's own post code, so identity is already established: prefer the
  // structured values for fields where they exist, and use the rendered DOM
  // only when the payload lacks that field (or has a shorter caption).
  const embedded = igExploreMetaFor(ownCode);
  const adSignals = igAdSignals(element);
  let author = igAuthor(element);
  if (author.name === "Unknown" && options.pageAuthor) author = options.pageAuthor;
  applyIgFollowers(element, author);
  if (embedded?.username.trim()) {
    author = {
      ...author,
      name: embedded.fullName.trim() || embedded.username,
      handle: embedded.username,
      url: `https://www.instagram.com/${embedded.username}/`,
      id: embedded.userId ?? author.id,
      avatar: embedded.avatar ?? author.avatar,
      // A false/undefined payload flag must not erase a badge the DOM shows
      // (the embed's owner object is the same author, just a different view).
      verified: embedded.verified === true || author.verified === true ? true : undefined,
    };
  }
  const caption = igCaption(element, author);
  let text = caption.text;
  // Explore tile badges: the icon's <title> makes the whole tile's textContent
  // read "Reel"/"Carousel"; that is a glyph label, never the caption. Only the
  // Explore tile is exempt — a feed post's own "reel" label is real text.
  if (exploreTile && /^(?:reels?|carousel|photos?|videos?|play|image)$/i.test(text)) text = "";
  // Captions are text, not numbers: choose the more complete copy. The
  // embedded caption usually has the full text while the DOM clamps it with
  // an ellipsis. If the payload itself is shorter (or missing), keep the
  // visible DOM caption rather than replacing it with an incomplete value.
  // A visible translation is the exception: the payload holds the original,
  // so keep what the reader saw as `text` and its original as `sourceText`.
  const translatedCaption = igCaptionTranslationState(element, caption.node);
  const captionChoice = chooseIgCaption(text, embedded?.caption, translatedCaption);
  text = captionChoice.text;
  // Navigation/suggestion shells have no real author and no real caption.
  if (!exploreTile && text && isIgChromeText(text)) return null;
  const shellText = normalizeWhitespace(
    (element.innerText || element.textContent || "").slice(0, 400),
  );
  if (!exploreTile && shellText && isIgChromeText(shellText)) return null;
  let media = igOwnMedia(element, ownCode, hasVideo);
  // Only fill a missing cover from embedded JSON. A video that already has
  // a DOM poster must not grow a second poster entry (the embedded URL is
  // often the same image at another size, so URL equality is not enough).
  // A photo already has durable DOM media, so its embedded thumbnail is not
  // a missing cover and must not be added as a second copy of the picture.
  const hasPoster = media.some((item) => item.kind === "poster");
  if (embedded?.poster && !hasPoster && (hasVideo || media.length === 0)) {
    media = withIgPoster(media, {
      url: embedded.poster,
      kind: "poster",
      width: embedded.posterWidth,
      height: embedded.posterHeight,
    });
  }
  media = preferIgPoster(media);
  // Require the post's own permalink. The only exception is an unlinked
  // sponsored feed card: it keeps its `isAd` flag and a content-derived id,
  // but only when it has a real author, caption and media (never nav chrome).
  if (!permalink) {
    if (adSignals.length === 0) return null;
    // A real video card always has its <video>/player even when Instagram's
    // autoplay already removed the thumbnail; keep the ad row (with its
    // kind video) rather than silently dropping it. Non-video ad cards
    // still need a durable image so nav chrome cannot pass as a post.
    const hasNoDurableMedia = media.length === 0 && !hasVideo;
    // A qualified video ad can have a genuinely short caption ("Example caption",
    // five characters). Admit that only when the text came from a real
    // caption node (never a flattened chrome fallback) and contains a letter,
    // so counts/CTA buttons/nav fragments cannot stand in for a caption.
    // Non-video ads and all other unlinked cards retain the 12-char floor.
    const shortVideoAdCaption =
      hasVideo && caption.node !== null && text.length >= 2 && /\p{L}/u.test(text);
    if (
      author.name === "Unknown" ||
      (text.length < 12 && !shortVideoAdCaption) ||
      hasNoDurableMedia
    ) {
      return null;
    }
  }
  // Explore's reel tiles expose only the permalink (no author/caption in the
  // DOM); the post can still be kept and enriched when its permalink opens.
  if (author.name === "Unknown" && !text && !exploreTile) return null;
  const posted = igPosted(element, permalink?.externalId ?? "");
  // A matched `taken_at` is an exact epoch second. DOM dates are relative or
  // localized labels, so the structured value wins even when both are present.
  if (embedded?.takenAt) posted.at = embedded.takenAt * 1000;
  const lang = igLangTag(caption.node, element);
  const edited =
    igEdited(element, author, posted.label) || igCaptionEdited(caption.node, author);
  const audio = igAudio(element);
  const coauthors = igCoauthors(element, author, permalink?.externalId ?? null);
  const domStats = statsOf(element);
  const metaStats: PostStats = {};
  if (embedded) {
    if (embedded.likes !== undefined) metaStats.reactions = embedded.likes;
    if (embedded.comments !== undefined) metaStats.comments = embedded.comments;
    if (embedded.views !== undefined) metaStats.views = embedded.views;
  }
  // Counts are exact in the matched payload ("2,496"), while DOM counters are
  // often rounded ("2.5K") or localized. Structured values win field by field;
  // whatever the payload does not provide still comes from the DOM.
  const mergedStats: PostStats = { ...(domStats ?? {}), ...metaStats };
  const stats = Object.keys(mergedStats).length > 0 ? mergedStats : undefined;

  return buildDraft({
    platform: "instagram",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext(igSurface(location.pathname), author.name),
    postedAt: posted.at,
    translatedFrom: captionChoice.translated ? captionChoice.translatedFrom : undefined,
    sourceText: captionChoice.sourceText,
    postedLabel: posted.label,
    stats,
    durationSec: hasVideo ? embedded?.durationSec : undefined,
    adSignals,
    lang,
    edited: edited || undefined,
    audio,
    coauthors: coauthors.length > 0 ? coauthors : undefined,
    // A `/p/` card (or an unlinked ad card) with a player is a video post;
    // `/reel/` permalinks already carry their own kind.
    kind: hasVideo && permalink?.kind !== "reel" ? "video" : undefined,
  });
}

/**
 * Tile-grid enrichment (Explore, profile, Saved): a bare tile anchor that
 * arrived after the first embedded payload only has its permalink. Its public
 * embed page carries the author, caption, counts and poster.
 */
export async function enrichIgTile(
  draft: PostDraft,
  element: HTMLElement,
  options: { allowKnownAuthor?: boolean } = {},
): Promise<PostDraft | null> {
  if (!element.matches("a[href]")) return null;
  if (draft.author.name !== "Unknown" && !options.allowKnownAuthor) return null;
  const code = draft.externalId;
  if (!/^[A-Za-z0-9_-]+$/.test(code)) return null;
  const meta = await igExploreMetaFromEmbed(code);
  return meta ? withIgExploreMeta(draft, meta) : null;
}

/**
 * Feed/detail video enrichment: a video card whose DOM had no poster
 * (blob: stream, no player <img>, no video[poster]). Its public embed page has
 * the cover. Gate on "video and still no poster" so photos and already-covered
 * videos never add a request.
 */
export async function enrichIgVideoPoster(draft: PostDraft, element: HTMLElement): Promise<PostDraft | null> {
  if (!igHasVideo(element)) return null;
  if (draft.media.some((item) => item.kind === "poster")) return null;
  const code = draft.externalId;
  if (!/^[A-Za-z0-9_-]+$/.test(code)) return null;
  const meta = await igExploreMetaFromEmbed(code);
  return meta ? withIgVideoPoster(draft, meta) : null;
}
