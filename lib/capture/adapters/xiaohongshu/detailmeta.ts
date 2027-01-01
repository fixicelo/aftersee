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
import { isLivePhotoVideo } from "./detail";
import type { XhsStateNote } from "./state";
import { stateIsVideo } from "./state";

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

function withoutHash(info: Permalink): Permalink {
  try {
    const url = new URL(info.observedUrl);
    url.hash = "";
    return { ...info, observedUrl: url.toString() };
  } catch {
    return info;
  }
}

/**
 * The live detail overlay tags its mask with the exact open note id
 * (`<div class="note-detail-mask" note-id="…">`), including when the address
 * bar still points at the feed. Use that verified identity as a structural
 * candidate; it is only an id, never another note's content.
 */
function detailOverlayNoteId(element: HTMLElement): string | null {
  const mask =
    element.closest<HTMLElement>(".note-detail-mask[note-id], [class*='note-detail-mask'][note-id]") ??
    element.querySelector<HTMLElement>(".note-detail-mask[note-id], [class*='note-detail-mask'][note-id]");
  const id = mask?.getAttribute("note-id")?.trim();
  return id && /^[A-Za-z0-9_-]{6,64}$/.test(id) ? id : null;
}

function detailPermalink(element: HTMLElement, pageUrl: URL): Permalink | null {
  const pageInfo = parsePermalink(pageUrl.href, "xiaohongshu");
  const pageId = pageInfo?.externalId;
  const parsed = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))
    .map((anchor) => parsePermalink(anchor.href, "xiaohongshu"))
    .filter((info): info is Permalink => info !== null);

  if (pageId) {
    const own = parsed.find((info) => info.externalId === pageId);
    return withoutHash(own ?? pageInfo);
  }

  // Overlay openings often leave the feed URL in the address bar, but the
  // open note's mask still carries its exact id.
  const overlayId = detailOverlayNoteId(element);
  if (overlayId) {
    const own = parsed.find((info) => info.externalId === overlayId);
    if (own) return withoutHash(own);
    const info = parsePermalink(
      `https://www.xiaohongshu.com/explore/${overlayId}`,
      "xiaohongshu",
    );
    if (info) return withoutHash(info);
  }

  // Some overlay openings do not update the address bar; the page's canonical
  // link / og:url still names the open note.
  const doc = element.ownerDocument;
  const headCandidates = [
    doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href,
    doc.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content,
  ];
  for (const candidate of headCandidates) {
    const info = candidate ? parsePermalink(candidate, "xiaohongshu") : null;
    if (info) return withoutHash(info);
  }

  // A single note target inside the detail root (its own copy/share link) is
  // the note. Background recommendations are outside this element.
  const unique = new Map<string, Permalink>();
  for (const info of parsed) if (!unique.has(info.externalId)) unique.set(info.externalId, info);
  if (unique.size === 1) {
    const only = [...unique.values()][0];
    if (only) return withoutHash(only);
  }

  const picked = pickPermalink(element, "xiaohongshu");
  return picked ? withoutHash(picked.info) : null;
}

const CHROME_LINE =
  /^(?:在\s*rednote\s*App.*|發現更多|发现更多|倍速|登錄|登录|登录后评论|登錄後評論|發送|发送|取消|活動|活动|打开App|打開App)$/i;

/** Text that is entirely app chrome (`在 rednote App / 发现更多 / 倍速`). */
function isChromeText(text: string): boolean {
  const lines = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 && lines.every((line) => CHROME_LINE.test(line));
}

/** A trailing "编辑于 昨天 <time> <region>" / "编辑于 <MM-DD>" line is a date label. */
const EDIT_LABEL_TEXT =
  /(?:^|\s)(?:編輯於|编辑于|更新于|更新於)\s*(?:\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|昨天|今天|前天|刚刚|剛剛|\d+\s*(?:秒钟|秒鐘|秒|分钟|分鐘|分|小时|小時|天|日|周|週|星期|个月|個月|月|年)\s*前)(?:\s+\d{1,2}:\d{2})?(?:\s+[\u4e00-\u9fff]{2,8})?\s*$/;

/** Drop app chrome lines and an appended edit/update label from the copy. */
function stripDetailChrome(raw: string): string {
  const lines = raw
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => Boolean(line) && !CHROME_LINE.test(line));
  return lines.join("\n").replace(EDIT_LABEL_TEXT, "").trim();
}

/** The page flagged the note as edited ("编辑于 …" / "已编辑"). */
const EDITED_LABEL = /(?:^|[\s·•|])(?:编辑于|編輯於|已编辑|已編輯|修改于|修改於|更新于|更新於|重新编辑|重新編輯)/;

/** Language the note text itself declares: its own `lang`, a tagged child, or an ancestor. */
function langOf(element: HTMLElement): string | undefined {
  const valid = (raw: string | null | undefined): string | undefined => {
    const tag = (raw ?? "").trim().replace(/_/g, "-");
    return tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
  };
  const candidates: Array<string | null | undefined> = [element.getAttribute("lang")];
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[lang]"))) {
    // Player chrome declares its own UI language; that is not the note's.
    if (node.closest(".video-js, .xgplayer, [class*='vjs-'], [class*='xgplayer']")) continue;
    if (!inNoise(node, element)) candidates.push(node.getAttribute("lang"));
  }
  for (let node = element.parentElement; node; node = node.parentElement) {
    candidates.push(node.getAttribute("lang"));
  }
  candidates.push(element.ownerDocument?.documentElement?.getAttribute("lang"));
  for (const raw of candidates) {
    const tag = valid(raw);
    if (tag) return tag;
  }
  return undefined;
}

/** "mm:ss" / "hh:mm:ss" → seconds (rejects impossible clock parts). */
function clockSeconds(raw: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (!match) return undefined;
  const first = Number(match[1]);
  const second = Number(match[2]);
  if (match[3] !== undefined) {
    const third = Number(match[3]);
    if (second > 59 || third > 59) return undefined;
    return first * 3600 + second * 60 + third;
  }
  return first * 60 + second;
}

/** A duration badge, an xgplayer time readout ("00:05 / 00:34") or a `<video>`. */
function domDuration(element: HTMLElement): number | undefined {
  const nodes = Array.from(
    element.querySelectorAll<HTMLElement>(
      '[class*="duration"], [class*="Duration"], [class*="video-time"], [class*="videoTime"], [class*="xgplayer-time"], [class*="xg-time"], xg-time, [class*="xgplayer"] [class*="time"]',
    ),
  );
  for (const node of nodes) {
    if (inNoise(node, element)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!text || text.length > 40) continue;
    // A player readout is "current / total": the total is the duration.
    const pair = /^(\d{1,2}:\d{2}(?::\d{2})?)\s*\/\s*(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(text);
    if (pair) {
      const seconds = clockSeconds(pair[2]!);
      if (seconds !== undefined && seconds > 0) return seconds;
      continue;
    }
    const seconds = clockSeconds(text);
    if (seconds !== undefined && seconds > 0) return seconds;
  }
  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    if (isLivePhotoVideo(video)) continue;
    const seconds = Number(video.duration);
    if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds);
  }
  return undefined;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/**
 * The detail state carries the video length even when the player chrome has
 * not mounted its time readout. Only video notes have it: LIVE-photo notes
 * (`type: normal`) keep their stills in `imageList` and must not get a duration.
 */
function stateDuration(note: XhsStateNote | null): number | undefined {
  if (!note || stateIsVideo(note) === false) return undefined;
  const video = recordOf(note.video);
  if (!video) return undefined;
  const media = recordOf(video.media);
  const videoMedia = recordOf(media?.video);
  const capa = recordOf(video.capa);
  const stream = recordOf(media?.stream);
  const codecs = ["h264", "h265", "av1", "h266"];
  const candidates: unknown[] = [
    videoMedia?.duration,
    capa?.duration,
    video.duration,
    videoMedia?.durationSeconds,
    ...codecs.flatMap((codec) => {
      const list = stream?.[codec];
      return Array.isArray(list) ? list.slice(0, 1).map((item) => recordOf(item)?.duration) : [];
    }),
  ];
  for (const raw of candidates) {
    const value = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  }
  return undefined;
}


export { withoutHash, detailPermalink, CHROME_LINE, isChromeText, EDIT_LABEL_TEXT, stripDetailChrome, EDITED_LABEL, langOf, clockSeconds, domDuration, recordOf, stateDuration };
