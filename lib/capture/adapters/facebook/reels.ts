import {
  authorIdFromHref,
  buildDraft,
  DEFAULT_STAT_RULES,
  findCardsByPermalinks,
  genericText,
  isPlausibleAuthor,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { isUiNoise, normalizeWhitespace, parseRelativeTime } from "../../../text";
import { parsePermalink } from "../../../canonical";
import { extractMediaScoped, firstPoster } from "../../../media";
import { parseFollowerLabel } from "../../../profiles";
import { safeHttpUrl } from "../../../url";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import {
  rememberFacebookOpenedFrom,
  takeFacebookOpenedFrom,
} from "../../facebook-navigation";
import { MESSAGE_SELECTOR, isInsideComment } from "./shared";
import {
  ACTION_LABELS,
  AD_LABELS,
  AD_LABEL_WITH_SEPARATOR_RE,
  MORE_LABELS,
  TRANSLATION_LABELS,
  escapeRegExp,
} from "../../../ui-vocab";

// Facebook hides the real number in a "See who reacted to this" summary row
// rendered as plain count cells: [reactions, comments, shares, ...]. The
// per-reaction aria-labels ("Like: N people") only cover one reaction type,
// so the summary total must win over statsFromVisible's label scan.
function outermost(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !items.some((other) => other !== item && other.contains(item)));
}

const REEL_ANCHOR = 'a[href*="/reel/"]';

const REEL_WATCH_PAGE = /^\/reel\/\d+\/?$/;
const REEL_BY_LABEL = /^\s*reel\s+by\s+/i;
const REEL_BY = /^\s*reel\s+by\s+(.+)$/i;
function labelAlternatives(labels: readonly string[]): string {
  return Array.from(new Set(labels))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
}
const FB_UI_LABELS = [...ACTION_LABELS, ...AD_LABELS, ...MORE_LABELS, ...TRANSLATION_LABELS];
// A translation label is only chrome when it is the whole line, or a suffix
// set off by sentence punctuation / a separator. Stripping *any* trailing
// occurrence used to delete real prose ending in "translated"/"translation".
const FB_TRANSLATION_LINE = new RegExp(
  `^(?:${labelAlternatives(TRANSLATION_LABELS)}|translated\\s+(?:from|by)\\s+\\S.*)$`,
  "iu",
);
const FB_TRANSLATION_INLINE = new RegExp(
  `([.!?。！？…])\\s+(?:${labelAlternatives(TRANSLATION_LABELS)})\\s*$`,
  "iu",
);
const FB_TRANSLATION_DELIMITED = new RegExp(
  `\\s*[·•—–|]\\s*(?:${labelAlternatives(TRANSLATION_LABELS)})\\s*$`,
  "iu",
);

/** Remove only unambiguous Facebook translation chrome, preserving prose. */
function stripFacebookTranslationChrome(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean);
  while (lines.length > 0 && FB_TRANSLATION_LINE.test(lines[lines.length - 1]!)) lines.pop();
  if (lines.length === 0) return "";
  const last = lines.length - 1;
  lines[last] = lines[last]!
    .replace(FB_TRANSLATION_INLINE, "$1")
    .replace(FB_TRANSLATION_DELIMITED, "")
    .trim();
  return lines.join("\n").trim();
}
const SLIDE_NOISE = new RegExp(`^(?:reels?|menu|${labelAlternatives(FB_UI_LABELS)})$`, "iu");

function isReelWatchPage(): boolean {
  return REEL_WATCH_PAGE.test(location.pathname);
}

const FB_PHOTO_PERMALINK_PATH = /^\/photo(?:\.php)?\/?$/;

/**
 * A /photo/?fbid=... permalink opens Facebook's dedicated photo viewer. Like
 * the Reels watch page, the URL is the post's own permalink. The photo card
 * itself has no /photo anchor, so without this rule the record would be
 * derived and duplicate the group-feed photo post.
 */
function isFbPhotoPermalinkPage(): boolean {
  return FB_PHOTO_PERMALINK_PATH.test(location.pathname);
}

/**
 * Facebook's Reels viewer changes the URL to the next reel id before the new
 * caption renders. Capturing in that window would store the previous reel's
 * caption under the new id. Remember when the URL last changed and let the
 * viewer settle before reading id and caption together; the next dwell/exit
 * pass re-reads both. Any adapter call (not just extract) refreshes the
 * timestamp so a URL change is noticed even when no capture follows it
 * immediately.
 */
const REEL_WATCH_SETTLE_MS = 1_000;
let reelWatchHref = "";
let reelWatchHrefAt = 0;
let reelWatchTrusted = false;

function noteReelWatchHref(): void {
  if (!isReelWatchPage()) {
    reelWatchHref = "";
    reelWatchHrefAt = 0;
    reelWatchTrusted = false;
    return;
  }
  const href = location.href;
  if (href !== reelWatchHref) {
    // The first reel observed after leaving the viewer is trusted at once:
    // there is no earlier caption it could be confused with.
    reelWatchTrusted = reelWatchHref === "";
    reelWatchHref = href;
    reelWatchHrefAt = Date.now();
  }
}

/** true when the current reel URL has been stable long enough to trust the
 * caption that is on screen with it. */
function reelWatchSettled(): boolean {
  if (!isReelWatchPage()) return true;
  noteReelWatchHref();
  if (reelWatchTrusted) return true;
  return Date.now() - reelWatchHrefAt >= REEL_WATCH_SETTLE_MS;
}

/**
 * A post opened in Facebook's overlay dialog pushStates the post's permalink,
 * but feed cards behind the dialog keep query-only anchors and must stay on
 * their content-derived ids. Only an element inside a visible dialog may
 * treat the current URL as its own permalink.
 */
function isInsidePostDialog(element: HTMLElement): boolean {
  const dialog = element.closest<HTMLElement>('[role="dialog"]');
  if (!dialog) return false;
  const rect = dialog.getBoundingClientRect?.();
  return Boolean(rect && rect.width > 0 && rect.height > 0);
}

/**
 * Did this click plausibly open the post the clicked card represents? Like /
 * share / author links must not leave a navigation hint behind; Comment
 * controls and post-like anchors (including Facebook's query-only tracking
 * anchors) do.
 */
function isPostOpenClick(target: Element): boolean {
  const control = target.closest<HTMLElement>('a[href], [role="button"], [role="link"], button');
  if (!control) return false;
  const anchor =
    control instanceof HTMLAnchorElement ? control : control.closest<HTMLAnchorElement>("a[href]");
  const label = normalizeWhitespace(
    `${control.getAttribute("aria-label") ?? ""} ${control.getAttribute("title") ?? ""} ${
      control.textContent ?? ""
    }`,
  );
  if (
    /^(?:like|unlike|remove like|love|haha|wow|sad|angry|share|send|save|follow|following)\b/i.test(
      label,
    )
  ) {
    return false;
  }
  if (
    /\bcomments?\b/i.test(label) ||
    DEFAULT_STAT_RULES.some((rule) => rule.field === "comments" && rule.label.test(label))
  ) {
    return true;
  }
  if (!anchor) return false;
  const raw = (anchor.getAttribute("href") ?? "").trim();
  if (!raw || raw.startsWith("#")) return false;
  return raw.startsWith("?") || parsePermalink(anchor.href, "facebook") !== null;
}

/**
 * A reel watch page has no feed card: just one player (plus a preloaded
 * neighbour) and a caption block next to it. Use the highest ancestor of the
 * on-screen video that still holds a single video as the card, so the
 * extractor can reach the author and caption.
 */
function reelWatchCard(root: ParentNode): HTMLElement | null {
  const videos = Array.from(root.querySelectorAll<HTMLVideoElement>("video"));
  if (videos.length === 0) return null;
  const viewportCenter = window.innerHeight / 2;
  const scored = videos
    .map((video) => {
      const rect = video.getBoundingClientRect?.();
      if (!rect || rect.width < 80 || rect.height < 80) return null;
      return { video, distance: Math.abs(rect.top + rect.height / 2 - viewportCenter) };
    })
    .filter((entry): entry is { video: HTMLVideoElement; distance: number } => entry !== null)
    .sort((a, b) => a.distance - b.distance);
  const video = scored[0]?.video ?? videos[0]!;
  let card: HTMLElement = video;
  for (let node = video.parentElement; node && node !== document.body; node = node.parentElement) {
    if (node.querySelectorAll("video").length > 1) break;
    card = node;
  }
  return card;
}

/**
 * The caption block on a reel page; metrics are short and stay filtered out.
 * `skip` lets a caller rule out `[dir="auto"]` blocks that are not the caption
 * (the Watch video page passes its comment units).
 */
function reelCaption(
  element: HTMLElement,
  skip?: (node: HTMLElement) => boolean,
): string | undefined {
  const texts = Array.from(element.querySelectorAll<HTMLElement>('[dir="auto"]'))
    .filter((node) => !skip?.(node))
    // The Watch viewer header (`profile_name` + verified-badge tooltip inside
    // an <h2>) also carries dir="auto" and is far longer than a short caption:
    // a live Watch page once rendered an account name followed by "Accounts with a verified badge…".
    // It is author chrome, not caption prose.
    .filter(
      (node) =>
        !node.querySelector('h1, h2, h3, h4, [data-ad-rendering-role="profile_name"]'),
    )
    .map((node) => stripFacebookTranslationChrome(node.innerText || node.textContent || ""))
    .filter((text) => text.length >= 12 && !/^\d[\d.,]*[km]?$/i.test(text))
    // Facebook pads the relative timestamp with a combining mark after every
    // character (a 181-character corrupted caption line). The
    // inflated length would beat every real caption — never treat an
    // obfuscated chrome line as caption prose.
    .filter((text) => !isUiNoise(text));
  return texts.sort((a, b) => b.length - a.length)[0];
}

function reelId(anchor: HTMLAnchorElement): string | undefined {
  return anchor.href.match(/\/reel\/(\d+)/)?.[1];
}

function spansMultipleReels(element: HTMLElement): boolean {
  const ids = new Set<string>();
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>(REEL_ANCHOR))) {
    const id = reelId(anchor);
    if (id) ids.add(id);
    if (ids.size > 1) return true;
  }
  return false;
}

/**
 * The caption text of a single reel tile. Reel shelves in the live feed have
 * no MESSAGE_SELECTOR and their anchor has no visible text, so a caption (if
 * any) is a `[dir="auto"]` block; cover-only tiles yield "".
 */
function slideText(element: HTMLElement): string {
  const message = element.querySelector<HTMLElement>(MESSAGE_SELECTOR);
  if (message) {
    const text = normalizeWhitespace(message.innerText || message.textContent || "");
    if (text.length > 0) return text;
  }
  const caption = reelCaption(element);
  if (caption) return caption;
  const texts = Array.from(element.querySelectorAll<HTMLElement>('[dir="auto"]'))
    .map((node) => normalizeWhitespace(node.innerText || node.textContent || ""))
    .filter(
      (text) =>
        text.length > 0 &&
        !SLIDE_NOISE.test(text) &&
        !/^\d[\d.,]*\s*[km]?$/i.test(text) &&
        !/^reel\s+by\b/i.test(text),
    );
  return texts.sort((a, b) => b.length - a.length)[0] ?? "";
}

/**
 * Reels render as one horizontal carousel per feed unit, so the feed unit is
 * one card even when it holds five reels. Each reel is its own record: climb
 * from the reel anchor until the ancestor would span a second reel, and use
 * that inner tile as the card. Feed units with a single reel are untouched.
 *
 * Live "Reels" shelves render cover-only tiles with `aria-label="Reel by X"`:
 * splitting them produced Unknown/no-caption/reel records for 6 of 15
 * Facebook captures. For such a shelf (or a carousel where some tiles do
 * carry captions) only slides with real caption text become posts. Plain
 * unlabelled carousels keep the same behaviour.
 */
function splitReelCarousels(items: HTMLElement[]): { items: HTMLElement[]; skipped: number } {
  const out: HTMLElement[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const item of items) {
    if (!spansMultipleReels(item)) {
      out.push(item);
      continue;
    }
    const anchors = Array.from(item.querySelectorAll<HTMLAnchorElement>(REEL_ANCHOR));
    const tiles: HTMLElement[] = [];
    for (const anchor of anchors) {
      const id = reelId(anchor);
      if (!id || seen.has(id)) continue;
      let card: HTMLElement = (anchor.parentElement as HTMLElement | null) ?? anchor;
      if (spansMultipleReels(card)) card = anchor;
      let node = card.parentElement;
      while (node && node !== item && !spansMultipleReels(node)) {
        card = node;
        node = node.parentElement;
      }
      seen.add(id);
      tiles.push(card);
    }
    const liveShelf = anchors.some((anchor) => REEL_BY_LABEL.test(anchor.getAttribute("aria-label") ?? ""));
    const hasCaption = tiles.some((tile) => slideText(tile).length > 0);
    for (const tile of tiles) {
      if ((liveShelf || hasCaption) && slideText(tile).length === 0) {
        skipped += 1;
        continue;
      }
      out.push(tile);
    }
  }
  return { items: out, skipped };
}

const FB_AD_LABEL = AD_LABEL_WITH_SEPARATOR_RE;

/** Facebook renders "Ad ·" (label plus separator) which the generic exact-label
 * scan skips. Only short header labels outside the caption/comments count. */
function fbAdSignals(element: HTMLElement): string[] {
  const out: string[] = [];
  const card = element.getBoundingClientRect?.();
  for (const node of Array.from(
    // Plain divs too: the feed's "Ad ·" label is a bare div, not a span.
    element.querySelectorAll<HTMLElement>("span, a, div, [role='link']"),
  )) {
    if (out.length >= 3) break;
    const raw = (node.textContent || "").trim();
    if (!raw || raw.length > 40) continue;
    // No English keyword pre-filter: FB_AD_LABEL below is the single gate, so a
    // localized label ("Patrocinado", "Gesponsert", "Publicidad") is not
    // dropped before the regex can see it.
    const text = normalizeWhitespace(raw.replace(/[\u200b-\u200d\u2060\ufeff]/g, ""));
    if (!text || !FB_AD_LABEL.test(text)) continue;
    if (node.closest(MESSAGE_SELECTOR) || isInsideComment(node, element)) continue;
    const rect = node.getBoundingClientRect?.();
    // Reels show the "Ad" label under the caption at the bottom of the player,
    // far past the 45% header cutoff (a live Watch-tab capture). The cutoff
    // only makes sense for a feed card, where a late label is usually a
    // caption word.
    if (!isReelWatchPage() && card && card.height > 0 && rect && rect.top - card.top > card.height * 0.45) continue;
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

/** Comment/reply stickers are not post media. */
function fbMedia(element: HTMLElement): MediaRef[] {
  return extractMediaScoped(element, {
    filterElement: (node) => {
      for (let current: Element | null = node; current && current !== element; current = current.parentElement) {
        const label = current.getAttribute("aria-label") ?? "";
        if (/^(?:comment|reply) by\b/i.test(label)) return false;
        if ((current.getAttribute("data-testid") ?? "").toLowerCase().includes("comment")) return false;
        if (
          current.getAttribute("role") === "article" &&
          (/\bcomment\b/i.test(label) ||
            DEFAULT_STAT_RULES.some(
              (rule) => rule.field === "comments" && rule.label.test(label),
            ))
        ) {
          return false;
        }
      }
      return true;
    },
  });
}


export { stripFacebookTranslationChrome, outermost, REEL_ANCHOR, REEL_WATCH_PAGE, REEL_BY_LABEL, REEL_BY, SLIDE_NOISE, isReelWatchPage, FB_PHOTO_PERMALINK_PATH, isFbPhotoPermalinkPage, REEL_WATCH_SETTLE_MS, noteReelWatchHref, reelWatchSettled, isInsidePostDialog, isPostOpenClick, reelWatchCard, reelCaption, reelId, spansMultipleReels, slideText, splitReelCarousels, FB_AD_LABEL, fbAdSignals, fbMedia };
export type {  };
