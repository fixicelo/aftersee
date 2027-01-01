import { buildDraft, excludeMedia, mediaScoped, sourceContext } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { PostDraft, Surface } from "../../../types";
import { authorOf, chooseWeiboLink, isWeiboVideoDetailPage, isWeiboVideoPage } from "./links";
import { hiddenSourceText, isChromeOnlyBody, quotedFrom, textOf, translatedFromLabel, visibleBodyOf } from "./text";
import { mediaFilter } from "./media";
import { durationOf, hasEditedLabel, langOf, sourceOf, tvDuration, tvVideoMedia } from "./meta";
import { dateTimeStampOf, labelOf, parseWeiboDate, timeTitleOf } from "./time";
import { weiboStats } from "./stats";
import { topicsOf } from "./topics";

const ITEM_SELECTOR = "article";
/**
 * Weibo hashes its class names; the repost block keeps a "quote" token. The
 * current-year desktop feed wraps the quoted status in `.retweet` or
 * `.wbpro-feed-reText` (neither matches the old quote-token selector), so the
 * quoted text and image were read as part of the outer post.
 */
const QUOTE_SELECTOR =
  '[class*="_quote"], [class*="quote_"], .wbpro-quote, blockquote, .retweet, [class*="wbpro-feed-reText"]';
const UNKNOWN_AUTHOR = /^(?:unknown|未知|未知用户|未知用戶)$/i;

/**
 * Shared body of the four Weibo page extractors. A page type owns its own
 * entrypoint in `./pages/<type>.ts` (which fixes the surface and any
 * page-specific URL handling); the DOM of a status card is the same shape on
 * every surface, so its reading rules live here once.
 */
export function extractWeiboCard(element: HTMLElement, surface: Surface): PostDraft | null {
  // A page shell around a status card is not itself a post: reading it
  // merges the article with the video modal, unrelated avatars and stats.
  const isArticle = element.tagName === "ARTICLE";
  if (!isArticle && element.querySelector(ITEM_SELECTOR)) return null;
  const quoted = quotedFrom(element);
  const author = authorOf(element, quoted);
  const picked = chooseWeiboLink(element, author.handle);
  // Player chrome ("按【Esc】退出网页全屏模式") is not a caption. Reject a
  // shell in which that is the only body text, even when a wide ancestor
  // gives the card a plausible unknown/any author or four poster images.
  if (isChromeOnlyBody(visibleBodyOf(element, quoted))) return null;
  let text = textOf(element, quoted);
  const translatedFrom = translatedFromLabel(element, quoted);
  const source = sourceOf(element, quoted);
  // The source label normally lives in the header, never in the `_text_`
  // body. If a header-less card fell back to the generic text it can leak
  // there; drop the exact line so the same label is stored only as `source`.
  if (source) {
    const lines = text.split("\n");
    const kept = lines.filter((line) => normalizeWhitespace(line) !== source);
    if (kept.length !== lines.length) text = kept.join("\n");
  }
  const ownerSelector = quoted ? QUOTE_SELECTOR : undefined;
  const scoped = mediaScoped(element, ownerSelector, 12);
  // The avatar lives inside the card and was being stored twice: once as
  // author.avatar and again as the first post image. It is never post media.
  const withoutAvatar = author.avatar
    ? excludeMedia(scoped, [{ url: author.avatar, kind: "image" }])
    : scoped;
  const media = mediaFilter([
    ...(quoted ? excludeMedia(withoutAvatar, quoted.media) : withoutAvatar),
    ...tvVideoMedia(element),
  ]);
  const unknownAuthor = UNKNOWN_AUTHOR.test(author.name.trim());
  if (!picked && text.length < 12 && media.length === 0) return null;
  // A Weibo video page can expose a bare status shell with no author and no
  // text (just the player poster). That is page chrome, not a post. On the
  // tv/video player routes an unattributed shell is never a real post.
  if (unknownAuthor && (text.length < 12 || isWeiboVideoPage(location.href))) return null;

  const label = labelOf(element);
  const stats = weiboStats(element, quoted);
  // Only a labelled translation makes a hidden twin the original source.
  const sourceText = translatedFrom ? hiddenSourceText(element, quoted, text) : undefined;

  const draft = buildDraft({
    platform: "weibo",
    element,
    permalink: picked?.info ?? null,
    author,
    text,
    media,
    context: sourceContext(surface, "微博", location.href),
    postedLabel: label,
    postedAt:
      parseWeiboDate(timeTitleOf(element)) ?? dateTimeStampOf(element) ?? parseWeiboDate(label),
    stats,
    quoted: quoted?.ref ?? null,
    lang: langOf(element),
    edited: hasEditedLabel(element, quoted) || undefined,
    source,
    translatedFrom,
    sourceText,
    topics: topicsOf(element, quoted?.node ?? null),
  });
  if (!draft) return null;
  // A text status can host a video; the URL shape says "post", the card says
  // otherwise, and the format filter is a main way people search. A video
  // player link in the card is as strong a signal as the markup.
  if (
    draft.kind === "post" &&
    (picked?.hasVideoLink ||
      isWeiboVideoDetailPage(location.href) ||
      element.querySelector('[class*="_video"], video[poster]'))
  ) {
    draft.kind = "video";
  }
  if (draft.kind === "video") {
    const durationSec = durationOf(element, quoted) ?? tvDuration(element);
    if (durationSec !== undefined) draft.durationSec = durationSec;
  }
  return draft;
}
