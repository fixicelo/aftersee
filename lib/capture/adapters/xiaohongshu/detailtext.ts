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
import type { XhsPostStats, XhsStateNote } from "./state";
import { countIn, hasMagnitudeCount, roundedCountIn, stateStats } from "./state";
import { isChromeText, stripDetailChrome } from "./detailmeta";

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

function detailText(root: HTMLElement, note: XhsStateNote | null = null): string {
  const titleNode =
    root.querySelector<HTMLElement>("#detail-title") ??
    root.querySelector<HTMLElement>(".note-content .title, .note-info .title, [class*='note-content'] .title");
  const descNode =
    root.querySelector<HTMLElement>("#detail-desc") ??
    root.querySelector<HTMLElement>(
      ".note-content .desc, .note-info .desc, [class*='note-content'] .desc, [class*='note-desc']",
    );
  // The DOM anchors are the live copy; the state is the fallback for the
  // brief moment before the title/description nodes hydrate. A chrome-only
  // anchor ("在 rednote App" / "发现更多") is not real copy and must not win
  // over the state either.
  const domTitle = normalizeWhitespace(titleNode?.textContent ?? "");
  const domDesc = normalizeWhitespace(descNode?.textContent ?? "");
  const title =
    (isChromeText(domTitle) ? "" : domTitle) || normalizeWhitespace(note?.title ?? "");
  const stateDesc = normalizeWhitespace(note?.desc ?? "");
  let desc = stripDetailChrome(domDesc) || stateDesc;
  // The mounted DOM clamps long descriptions with "…展开". The embedded
  // state holds the full copy, so when the visible text is demonstrably a
  // truncated prefix of it, make the full state description the post text.
  if (stateDesc) desc = preferFullStateDescription(desc, stateDesc);
  if (title && desc === title) desc = "";
  if (title || desc) return [title, desc].filter(Boolean).join("\n");
  if (titleNode || descNode) {
    // Anchors exist but carry only chrome (and the state has no copy to
    // replace it with). Return the raw chrome so `extractDetail` rejects the
    // read instead of falling through to a whole-content clone.
    return [domTitle, domDesc].filter(Boolean).join("\n");
  }

  // Old layout without the #detail-title / #detail-desc anchors: the page
  // state is cleaner than cloning note-content (which can still drag in
  // navigation or comment fragments).
  if (note) {
    const fromState = [normalizeWhitespace(note.title ?? ""), normalizeWhitespace(note.desc ?? "")].filter(Boolean);
    if (fromState.length > 0) return [...new Set(fromState)].join("\n");
  }

  // Old layout without the #detail-* anchors: the note's own copy, never the
  // whole overlay (which would drag in comments and recommendations).
  const content = root.querySelector<HTMLElement>(".note-content, [class*='note-content']");
  if (!content) return "";
  const clone = content.cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll(
      ".bottom-container, .date, .note-content-see-original, button, .author, .author-wrapper, .author-container, .media-container, .comments-container, .comment-item, [class*='comment-item'], [class*='hover-preview'], .note-item, [class*='recommend']",
    )
    .forEach((node) => node.remove());
  return normalizeWhitespace(clone.textContent ?? "");
}

/** The text trailing an XHS "展开" truncation affordance. */
const TRUNCATION_SUFFIX = /(?:\s*(?:…+|\.{3,}|展开|展開|展开全文|展開全文|全文|更多|more))+\s*$/i;

/**
 * Promote the embedded state description only when the DOM text is provably
 * a clipped prefix of it (optionally followed by a "展开" affordance). A DOM
 * description that differs in any other way is still the live copy.
 */
function preferFullStateDescription(domDescription: string, stateDescription: string): string {
  const dom = normalizeWhitespace(domDescription);
  const state = normalizeWhitespace(stateDescription);
  if (!dom || !state || dom === state) return dom;
  const prefix = dom.replace(TRUNCATION_SUFFIX, "").trim();
  if (!prefix) return dom;
  return state.startsWith(prefix) && state.length > prefix.length ? state : dom;
}

function detailEngageBar(root: HTMLElement): HTMLElement {
  const selectors = [
    ".interactions.engage-bar",
    ".engage-bar",
    '[class*="engage-bar"]',
    ".interactions",
    '[class*="interactions"]',
    ".interact-container",
    '[class*="interact-container"]',
  ];
  for (const selector of selectors) {
    const node = Array.from(root.querySelectorAll<HTMLElement>(selector)).find(
      (candidate) =>
        !inNoise(candidate, root) &&
        Boolean(
          candidate.querySelector(
            '[class*="like-wrapper"], [class*="chat-wrapper"], [class*="collect-wrapper"], [class*="like-count"]',
          ),
        ),
    );
    if (node) return node;
  }
  return root;
}

/**
 * The note detail's comment-list header is a structural counter on the live
 * page: `.comments-container > .total`. Its text is localized (for example
 * "共 382 条评论" or "382 comments") or just a bare number, so only the
 * number matters. Keep this scoped to the header node: scanning the whole
 * note's text for a Chinese "共 N 条评论" sentence both required that exact
 * wording and could pick up text a user wrote in the description.
 */
function detailCommentTotal(root: HTMLElement): { value: number; rounded: boolean } | undefined {
  const node = Array.from(
    root.querySelectorAll<HTMLElement>(
      ".comments-container > .total, [class*='comments-container'] > [class*='total']",
    ),
  ).find((candidate) => !candidate.closest(".comment-item"));
  const text = normalizeWhitespace(node?.textContent ?? "");
  if (!text || text.length > 40) return undefined;
  const value = parseCompactCount(text);
  if (value === undefined) return undefined;
  return { value, rounded: hasMagnitudeCount(text) };
}

function detailStats(root: HTMLElement, note: XhsStateNote | null = null): PostStats | undefined {
  const bar = detailEngageBar(root);
  const reactionSelectors = [
    '[class*="like-wrapper"] .count',
    '[class*="like-wrapper"]',
    '[class*="like-count"]',
    '[class*="like"] .count',
  ];
  const commentSelectors = [
    '[class*="chat-wrapper"] .count',
    '[class*="chat-wrapper"]',
    '[class*="comment-wrapper"] .count',
    '[class*="comment-wrapper"]',
    '[class*="comment-count"]',
  ];
  const shareSelectors = [
    '[class*="share-wrapper"] .count',
    '[class*="share-count"]',
  ];
  const collectSelectors = [
    '[class*="collect-wrapper"] .count',
    '[class*="collect-wrapper"]',
    '[class*="collect-count"]',
  ];
  const reactions = countIn(bar, reactionSelectors);
  const commentTotal = detailCommentTotal(root);
  const comments = countIn(bar, commentSelectors) ?? commentTotal?.value;
  const shares = countIn(bar, shareSelectors);
  // 收藏 sits between 评论 and 分享 in the detail engage bar.
  const collects =
    countIn(bar, collectSelectors) ?? countIn(root, collectSelectors);

  // Which visible counters were shown in rounded magnitude notation? Such a
  // value is only an approximation, so the exact structured counter may win
  // even when it is numerically smaller than the parsed display value.
  const rounded: Partial<Record<StatField, boolean>> = {
    reactions: roundedCountIn(bar, reactionSelectors),
    comments: roundedCountIn(bar, commentSelectors) || Boolean(commentTotal?.rounded),
    shares: roundedCountIn(bar, shareSelectors),
    collects: roundedCountIn(bar, collectSelectors) || roundedCountIn(root, collectSelectors),
  };

  // Labeled buttons such as "讚 1.2萬" / "分享 62" in simpler layouts.
  const visible =
    reactions === undefined || comments === undefined || shares === undefined
      ? statsFromVisible(bar)
      : undefined;
  const finalReactions = reactions ?? visible?.reactions;
  const finalComments = comments ?? visible?.comments;
  const finalShares = shares ?? visible?.shares;

  const fromDom: XhsPostStats = {};
  if (finalReactions !== undefined) fromDom.reactions = finalReactions;
  if (finalComments !== undefined) fromDom.comments = finalComments;
  if (finalShares !== undefined) fromDom.shares = finalShares;
  if (collects !== undefined) fromDom.collects = collects;

  // The state's interactInfo carries the same counters plus 收藏, and is not
  // subject to lazy rendering. Take the larger value per field: either source
  // can lag (a state key may be missing, or the DOM may be the only place a
  // counter rendered), and a blank state counter read as 0 must never
  // overwrite a number the DOM already showed. This matches mergeStats.
  const fromState = stateStats(note) ?? {};
  const merged: XhsPostStats = { ...fromDom };
  for (const key of Object.keys(fromState) as Array<StatField>) {
    const value = fromState[key];
    if (value === undefined) continue;
    const domValue = merged[key];
    if (domValue === undefined) {
      merged[key] = value;
    } else if (rounded[key] && value > 0) {
      // A rounded DOM count is not an upper bound: a non-blank exact state
      // value wins even when smaller. A blank state counter (0) still never
      // erases a visible number.
      merged[key] = value;
    } else {
      merged[key] = Math.max(domValue, value);
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

const DATE_HINT =
  /(?:\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}|\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|\d+\s*(?:秒|秒钟|分钟|分鐘|分|小时|小時|天|日|周|週|星期)\s*前|今天|昨天|前天|刚刚|剛剛|編輯於|编辑于|更新于)/;

function validDateParts(year: number, month: number, day: number): boolean {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function localStamp(year: number, month: number, day: number, hour = 0, minute = 0): number | null {
  if (!validDateParts(year, month, day)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

/**
 * Parse the detail page's date label. XHS shows absolute dates such as
 * "<YYYY-MM-DD>", "編輯於 <YYYY-MM-DD> Region", "<MM-DD>", or relative labels like
 * "<N>天前" / "<N>小时前" / "今天 <time>".
 */
function parseDetailDate(raw: string, now = new Date()): number | null {
  const label = normalizeWhitespace(raw);
  if (!label) return null;

  const relative = /(\d+)\s*(秒钟|秒鐘|秒|分钟|分鐘|分|小时|小時|天|日|周|週|星期|个月|個月|月|年)\s*前/.exec(label);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2];
    if (Number.isFinite(amount)) {
      let ms = 0;
      if (/秒/.test(unit)) ms = amount * 1000;
      else if (/分/.test(unit)) ms = amount * 60_000;
      else if (/小时|小時/.test(unit)) ms = amount * 3_600_000;
      else if (/天|日/.test(unit)) ms = amount * 86_400_000;
      else if (/周|週|星期/.test(unit)) ms = amount * 7 * 86_400_000;
      else if (/月/.test(unit)) ms = amount * 30 * 86_400_000;
      else if (/年/.test(unit)) ms = amount * 365 * 86_400_000;
      if (ms > 0) return now.getTime() - ms;
    }
  }
  if (/^(?:刚刚|剛剛|片刻前|just now|now)$/i.test(label)) return now.getTime();

  const day = /^(今天|昨天|前天|today|yesterday)\s*(?:(\d{1,2}):(\d{2}))?/i.exec(label);
  if (day) {
    const offset = /今天|today/i.test(day[1]) ? 0 : /昨天|yesterday/i.test(day[1]) ? 1 : 2;
    const date = new Date(now.getTime());
    date.setDate(date.getDate() - offset);
    if (day[2] !== undefined) {
      date.setHours(Number(day[2]), Number(day[3] ?? 0), 0, 0);
    }
    return date.getTime();
  }

  const cleaned = label.replace(
    /^\s*(?:編輯於|编辑于|更新于|更新於|發佈於|发布于|发布于|发表于|發表於|edited|updated)\s*[:：]?\s*/i,
    "",
  );

  const full = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/.exec(cleaned);
  if (full) {
    const stamp = localStamp(
      Number(full[1]),
      Number(full[2]),
      Number(full[3]),
      full[4] ? Number(full[4]) : 0,
      full[5] ? Number(full[5]) : 0,
    );
    if (stamp !== null) return stamp;
  }

  // "<MM-DD>" / "<M月D日>" / "<MM-DD HH:mm>": no year shown, so use the current one
  // unless that puts the note in the future (then it is from last year).
  const short = /(?:^|\D)(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/.exec(cleaned);
  if (short) {
    const month = Number(short[1]);
    const dayOfMonth = Number(short[2]);
    const hour = short[3] ? Number(short[3]) : 0;
    const minute = short[4] ? Number(short[4]) : 0;
    if (validDateParts(now.getFullYear(), month, dayOfMonth) && hour <= 23 && minute <= 59) {
      let stamp = localStamp(now.getFullYear(), month, dayOfMonth, hour, minute);
      if (stamp !== null && stamp > now.getTime() + 86_400_000) {
        stamp = localStamp(now.getFullYear() - 1, month, dayOfMonth, hour, minute);
      }
      if (stamp !== null) return stamp;
    }
  }

  return parseRelativeTime(label, now);
}

/**
 * The state's `time` is the real publish timestamp; `lastUpdateTime` is only
 * the (possibly) edit time shown in the "编辑于 …" label. The visible label is
 * kept verbatim as `postedLabel`, while `postedAt` uses the true publish time.
 */
function statePublishTime(note: XhsStateNote | null): number | null {
  const value = Number(note?.time);
  if (!Number.isFinite(value) || value < 1_000_000_000_000 || value > Date.now() + 86_400_000) {
    return null;
  }
  return Math.round(value);
}

/**
 * The trailing region an XHS date label carries: "昨天 <time> Region" → "Region",
 * "<MM-DD> Region" → "Region", "编辑于 昨天 <time> <region>" → "<region>". The region is
 * only taken when it follows a complete date/time token, so free text that
 * happens to end with Han characters never becomes a location.
 */
export function locationFromLabel(label: string | null | undefined): string | undefined {
  if (!label) return undefined;
  const text = normalizeWhitespace(label);
  const match =
    /(?:^|\s)(?:\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|昨天|今天|前天|刚刚|剛剛|\d+\s*(?:秒钟|秒鐘|秒|分钟|分鐘|分|小时|小時|天|日|周|週|星期|个月|個月|月|年)\s*前|\d{1,2}:\d{2})\s+([\u4e00-\u9fff]{2,10})\s*$/.exec(
      text,
    );
  return match?.[1];
}

function detailDate(
  root: HTMLElement,
  note: XhsStateNote | null = null,
): { label: string | null; at: number | null } {
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      ".note-content .bottom-container .date, .bottom-container .date, .note-info .date, .date, [class*='publish-date'], [class*='post-date']",
    ),
  ).filter((node) => !inNoise(node, root));
  let label = normalizeWhitespace(candidates[0]?.textContent ?? "");

  if (!label) {
    const bottom = Array.from(root.querySelectorAll<HTMLElement>(".bottom-container")).find(
      (node) => !inNoise(node, root),
    );
    const bottomText = normalizeWhitespace(bottom?.textContent ?? "");
    if (bottomText && bottomText.length <= 48 && DATE_HINT.test(bottomText)) label = bottomText;
  }
  if (!label) {
    const content = root.querySelector<HTMLElement>(".note-content, [class*='note-content']");
    const lines = (content?.innerText ?? content?.textContent ?? "")
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    label =
      [...lines]
        .reverse()
        .find((line) => line.length <= 48 && DATE_HINT.test(line)) ?? "";
  }

  const fromState = statePublishTime(note);
  if (!label) return { label: null, at: fromState };
  return { label, at: fromState ?? parseDetailDate(label) };
}


export { detailText, detailEngageBar, detailStats, DATE_HINT, validDateParts, localStamp, parseDetailDate, statePublishTime, detailDate, preferFullStateDescription };
