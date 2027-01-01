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
import { surfaceOf } from "./cards";
import { EDITED_LABEL, detailPermalink, domDuration, isChromeText, langOf, stateDuration, stripDetailChrome } from "./detailmeta";
import { readStateNote, stateWasEdited } from "./state";
import { detailAuthor, detailIsVideo, detailMedia } from "./detail";
import { detailDate, detailStats, detailText } from "./detailtext";
import { locationFromLabel } from "./detailtext";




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

function extractDetail(
  element: HTMLElement,
  surface: Surface = surfaceOf(new URL(location.href)),
): PostDraft | null {
  const pageUrl = new URL(location.href);
  const permalink = detailPermalink(element, pageUrl);
  const note = readStateNote(element.ownerDocument, permalink?.externalId ?? null);
  const isVideo = detailIsVideo(element, note);
  const author = detailAuthor(element, note);
  const media = detailMedia(element, isVideo, note);
  const rawText = detailText(element, note);
  const text = stripDetailChrome(rawText);
  const stats = detailStats(element, note);
  const date = detailDate(element, note);

  // Chrome-only reads must never reach the merge: the merge guard keeps the
  // existing clean text, but the adapter should not emit junk in the first place.
  if (rawText && isChromeText(rawText)) return null;
  if (rawText && !text) return null;
  if (!permalink && text.length < 12 && media.length === 0) return null;
  if (!text && media.length === 0 && !permalink) return null;

  // The embedded state keeps the full description; the mounted DOM can clamp
  // it with "…展开". Only a description the stored text does NOT already
  // contain is worth carrying as `description`.
  const stateDesc = normalizeWhitespace(note?.desc ?? "");
  const description = stateDesc && !text.includes(stateDesc) ? stateDesc : undefined;
  const durationSec = isVideo ? stateDuration(note) ?? domDuration(element) : undefined;

  return buildDraft({
    platform: "xiaohongshu",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext(surface, undefined, location.href),
    postedAt: date.at,
    postedLabel: date.label,
    stats,
    kind: isVideo ? "video" : undefined,
    lang: langOf(element),
    description,
    durationSec,
    edited: EDITED_LABEL.test(date.label ?? "") || stateWasEdited(note) || undefined,
    location: locationFromLabel(date.label),
  });
}


export { extractDetail, activeDetailRoot, detailRootFor };
