import {
  buildDraft,
  excludeMedia,
  mediaScoped,
  pickAuthor,
  pickPermalink,
  postedLabelFrom,
  sourceContext,
} from "../../../adapter";
import { parsePermalink } from "../../../../canonical";
import type { Author, PostDraft, PostStats } from "../../../../types";
import { AUTHOR_ANCHORS, AUTHOR_OPTIONS, authorVerified, followersFrom, handleFromPermalink, identityLines } from "../author";
import { linkPreviewOf, outboundFrom } from "../links";
import { hasOwnVideo, normalizeVideoThumbKind } from "../media";
import { quotedFrom } from "../quote";
import { pageViews, threadsStats } from "../stats";
import { ownLines, rawThreadsText, threadsLang } from "../text";
import { topicsOf } from "../topics";
import type { ThreadsPage } from "./page-type";

/**
 * Page-specific rules a page extractor hands to the shared Threads card reader.
 * The card data itself is the same on every page; these two decisions differ by
 * page type and live with the page extractor, not in one global rule.
 */
export interface ThreadsCardRules {
  /**
   * Drop cards that are site chrome rather than posts: the feed's "people to
   * follow" suggestions and the user rows on search. They carry no permalink,
   * no media and no timestamp.
   */
  dropChromeCards: boolean;
  /**
   * Attribute the page-level "Thread / N views" header to the post whose code
   * matches the page URL. Only permalink pages (post, t-post) have that header.
   */
  pageHeaderViews: boolean;
}

/**
 * Reads one Threads post card. Page extractors call this with their own rules;
 * the adapter dispatcher chooses the page extractor from the URL.
 */
export function extractThreadsCard(element: HTMLElement, page: ThreadsPage, rules: ThreadsCardRules): PostDraft | null {
  const permalink = pickPermalink(element, "threads");
  const baseAuthor = pickAuthor(element, "threads", AUTHOR_ANCHORS, AUTHOR_OPTIONS);
  const quoted = quotedFrom(element, permalink?.info.externalId);
  const ownHandle = baseAuthor.handle ?? handleFromPermalink(permalink?.info.canonicalUrl);
  const author: Author = {
    ...baseAuthor,
    ...followersFrom(element, ownHandle, page.surface, quoted?.node ?? null),
  };
  if (authorVerified(element, author, quoted?.node ?? null)) author.verified = true;
  const text = ownLines(
    rawThreadsText(element),
    quoted?.text ?? "",
    quoted?.ref.author.name,
    [...identityLines(ownHandle), ...(author.name && author.name !== "Unknown" ? [author.name] : [])],
  );
  const topics = topicsOf(element, quoted?.node ?? null);
  const lang = threadsLang(element, text, quoted?.node ?? null);
  const scoped =
    quoted?.node?.matches('[data-pressable-container="true"], blockquote')
      ? mediaScoped(element, '[data-pressable-container="true"], blockquote')
      : mediaScoped(element);
  const media = normalizeVideoThumbKind(quoted ? excludeMedia(scoped, quoted.media) : scoped);
  // A video is a <video> player whose first-frame <img> is a "poster" after
  // normalization. Any video/poster in the gallery makes this a video post
  // (the same rule as X's hasVideo); mixed carousels keep real photos as
  // "image" alongside the posters.
  const hasVideo =
    media.length > 0 ? media.some((item) => item.kind !== "image") : hasOwnVideo(element, quoted?.node ?? null);
  const posted = postedLabelFrom(element);
  const stats: PostStats = { ...(threadsStats(element) ?? {}) };
  // The "Thread / N views" header is the permalink page's own. Replies and
  // sidebar cards rendered on that page don't own it: only the root post
  // whose code matches the page URL may take the header views.
  if (rules.pageHeaderViews) {
    const pagePost = parsePermalink(page.url.pathname, "threads");
    const isPageRoot = pagePost !== null && pagePost.externalId === permalink?.info.externalId;
    if (isPageRoot) {
      const views = pageViews(element.ownerDocument, pagePost.externalId);
      if (views !== undefined) stats.views = views;
    }
  }
  const outboundUrl = outboundFrom(element);
  const linkPreview = linkPreviewOf(element, quoted?.node ?? null);

  // Threads injects "people to follow" cards into the feed. They have no
  // permalink, no media and end in a follower count; they are not posts. A
  // suggestion card also has no timestamp in any language, so the missing
  // `<time>` is the locale-independent half of the filter.
  if (rules.dropChromeCards) {
    if (!permalink && media.length === 0 && !element.querySelector("time")) return null;
    if (!permalink && media.length === 0 && /\bfollowers?\b/i.test(text)) return null;
    if (!permalink && media.length === 0 && text.replace(/\s+/g, "").length < 24) return null;
  }

  return buildDraft({
    platform: "threads",
    element,
    permalink: permalink?.info ?? null,
    author,
    text,
    lang,
    media,
    context: sourceContext(page.surface, page.surface === "profile" ? author.name : undefined),
    postedAt: posted.at,
    postedLabel: posted.label,
    stats: Object.keys(stats).length > 0 ? stats : undefined,
    quoted: quoted?.ref ?? null,
    kind: hasVideo ? "video" : undefined,
    outboundUrl,
    topics,
    linkPreview,
  });
}
