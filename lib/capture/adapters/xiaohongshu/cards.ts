import {
  buildDraft,
  findCardsByPermalinks,
  genericText,
  mediaFor,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { domDuration, langOf, withoutHash } from "./detailmeta";
import { statePublishTime } from "./detailtext";
import { xiaohongshuSurfaceForUrl } from "./pages/page-type";
import {
  CARD_STAT_SELECTORS,
  cardAuthor,
  cardText,
  readStateNote,
  roundedCountIn,
  stateAuthorFields,
  stateStats,
  stateWasEdited,
  statsOf,
} from "./state";

const CARD_SELECTOR = 'section.note-item, div.note-item, [class*="note-item"]';

/** Elements rendered inside/around the open note that are not the note. */
const NOISE_SELECTOR = [
  ".comment-item",
  '[class*="comment-item"]',
  ".comments-container",
  '[class*="comments-container"]',
  '[class*="comments-el"]',
  ".xhs-note-hover-preview",
  '[class*="hover-preview"]',
  'section.note-item',
  ".note-item",
  '[class*="recommend"]',
  '[class*="related-note"]',
  ".xhs-rednote-sidebar",
  '[class*="rednote-sidebar"]',
  '[class*="download-attribution"]',
  ".login-modal",
  '[class*="login-modal"]',
  ".share-popup",
  '[class*="share-popup"]',
].join(", ");

/** The detail view always renders the note's own title/description anchors. */
const DETAIL_ANCHOR_SELECTOR = "#detail-title, #detail-desc";
/** Detail-overlay containers; only present when a note detail is actually open. */
const DETAIL_CONTAINER_SELECTOR = "#noteContainer, .note-detail-mask, [class*='note-detail-mask']";

function notNested(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(CARD_SELECTOR));
}

/** True when `node` is (or sits inside) chrome nested within `root`. */
function inNoise(node: Element | null, root: HTMLElement): boolean {
  let current: Element | null = node;
  while (current && current !== root) {
    if (current.matches(NOISE_SELECTOR)) return true;
    current = current.parentElement;
  }
  return false;
}

/**
 * Find the element that owns the currently open note detail.
 *
 * The detail page is an overlay on top of the home feed, so the whole document
 * contains the recommendation cards, hover previews and app-promo sidebar as
 * well. Starting from `#detail-title` / `#detail-desc`, climb to the note's
 * own container — never above it into the feed.
 */
function detailRootFor(element: HTMLElement): HTMLElement | null {
  const anchor = element.matches(DETAIL_ANCHOR_SELECTOR)
    ? element
    : element.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (!anchor) {
    // Layouts without the #detail-* anchors still open a detail overlay; the
    // container id/class is only mounted when a note detail is on screen.
    if (element.matches(DETAIL_CONTAINER_SELECTOR)) return element;
    return element.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
  }

  let node: HTMLElement | null = anchor.parentElement;
  let fallback: HTMLElement | null = null;
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.matches("#noteContainer, .note-container, [class*='note-container']")) return node;
    if (
      node.matches(
        ".note-detail-mask, [class*='note-detail-mask'], .note-detail, [class*='note-detail'], .note-scroller, [class*='note-scroller']",
      )
    ) {
      fallback ??= node;
      if (node.matches(".note-detail-mask, [class*='note-detail-mask'], .note-detail, [class*='note-detail']")) {
        return node;
      }
    }
    if (node.matches(".note-content, [class*='note-content']")) fallback ??= node;
    // A detail overlay can live inside a feed card; that card is still chrome.
    if (node.matches(CARD_SELECTOR)) break;
    node = node.parentElement;
  }
  return fallback ?? anchor.closest<HTMLElement>(".note-content, [class*='note-content']") ?? anchor.parentElement;
}

function activeDetailRoot(doc: Document): HTMLElement | null {
  const anchor = doc.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (anchor) return detailRootFor(anchor);
  return doc.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
}

function detailRootIn(root: ParentNode): HTMLElement | null {
  if (root instanceof HTMLElement && root.matches(DETAIL_ANCHOR_SELECTOR)) {
    return detailRootFor(root);
  }
  const anchor = root.querySelector<HTMLElement>(DETAIL_ANCHOR_SELECTOR);
  if (anchor) return detailRootFor(anchor);
  if (root instanceof HTMLElement && root.matches(DETAIL_CONTAINER_SELECTOR)) return root;
  return root.querySelector<HTMLElement>(DETAIL_CONTAINER_SELECTOR);
}

/* ------------------------------------------------------------------------- */
/* Feed / search cards                                                       */
/* ------------------------------------------------------------------------- */

const CARD_VIDEO_SELECTOR = [
  "video",
  ".play-icon",
  '[class*="play-icon"]',
  '[class*="playIcon"]',
  ".play",
  '[class*="play-btn"]',
  '[class*="play-button"]',
  '[class*="video-icon"]',
  '[class*="videoIcon"]',
  '[class*="duration"]',
  '[class*="video"]',
].join(", ");

function cardIsVideo(element: HTMLElement): boolean {
  if (element.matches('[class*="video"]')) return true;
  // Deliberately not `[class*="play"]`: the hover overlay adds `.playback-name`
  // ("倍速") to every card, which must not turn image notes into videos.
  return Boolean(element.querySelector(CARD_VIDEO_SELECTOR));
}

function extractCard(
  element: HTMLElement,
  surface: Surface = surfaceOf(new URL(location.href)),
): PostDraft | null {
  const picked = pickPermalink(element, "xiaohongshu");
  const permalink = picked ? withoutHash(picked.info) : null;
  const author = cardAuthor(element);
  const note = permalink ? readStateNote(element.ownerDocument, permalink.externalId) : null;
  const stateAuthor = stateAuthorFields(note);
  if ((!author.name || /^(?:Unknown|未知)$/i.test(author.name)) && stateAuthor.name) {
    author.name = stateAuthor.name;
  }
  if (!author.avatar && stateAuthor.avatar) author.avatar = stateAuthor.avatar;
  if (!author.handle && stateAuthor.userId) {
    author.handle = stateAuthor.userId;
    author.id = stateAuthor.userId;
    author.url ??= `https://www.xiaohongshu.com/user/profile/${stateAuthor.userId}`;
  }
  const isVideo = cardIsVideo(element);
  const rawMedia = mediaFor(element);
  const media = isVideo
    ? rawMedia.map((item, index): MediaRef =>
        index === 0 && item.kind === "image" ? { ...item, kind: "poster" } : item,
      )
    : rawMedia;
  const text = cardText(element, author, note);
  // Sidebar "hot search" and login prompts have neither media nor note links.
  if (!permalink && media.length === 0) return null;
  const durationSec = isVideo ? domDuration(element) : undefined;

  // A card can be matched to its __INITIAL_STATE__ note by the note id in
  // its own permalink. Use that typed state for a missing timestamp and for
  // counters the card did not render; rounded DOM counters lose to exact
  // non-blank state counters, while plain DOM numbers still take the max.
  const stats: PostStats = { ...(statsOf(element) ?? {}) };
  const stateCounts = stateStats(note) ?? {};
  for (const key of Object.keys(stateCounts) as Array<StatField>) {
    const value = stateCounts[key];
    if (value === undefined) continue;
    const domValue = stats[key];
    if (domValue === undefined) {
      stats[key] = value;
      continue;
    }
    const selectors =
      key === "reactions"
        ? CARD_STAT_SELECTORS.reactions
        : key === "comments"
          ? CARD_STAT_SELECTORS.comments
          : key === "shares"
            ? CARD_STAT_SELECTORS.shares
            : null;
    const rounded = selectors ? roundedCountIn(element, [...selectors]) : false;
    stats[key] = (rounded && value > 0) ? value : Math.max(domValue, value);
  }
  const mergedStats = Object.keys(stats).length > 0 ? stats : undefined;

  return buildDraft({
    platform: "xiaohongshu",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext(surface, undefined, location.href),
    postedAt: note ? statePublishTime(note) : null,
    postedLabel: null,
    stats: mergedStats,
    kind: isVideo ? "video" : undefined,
    lang: langOf(element),
    durationSec,
    edited: stateWasEdited(note) || undefined,
  });
}

function surfaceOf(url: URL): Surface {
  return xiaohongshuSurfaceForUrl(url);
}


export { CARD_VIDEO_SELECTOR, cardIsVideo, extractCard, surfaceOf };
