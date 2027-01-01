import { normalizeWhitespace } from "../../../text";
import type { MediaRef, Surface } from "../../../types";
import type { WeiboQuote } from "./text";
import { bodyNodeOf, visibleBodyOf } from "./text";
import { isWeiboVideoDetailPage } from "./links";

function surfaceOf(href: string): Surface {
  let path = "/";
  let host = "";
  try {
    const url = new URL(href);
    path = url.pathname;
    host = url.hostname.toLowerCase();
  } catch {
    path = "/";
  }
  // Domain search results live on s.weibo.com (and search.weibo.com), not on
  // the weibo.com timeline; the host is the only thing that distinguishes them.
  if (host === "s.weibo.com" || host === "search.weibo.com" || host === "s.weibo.cn") return "search";
  if (/^\/u\/\d+\/?$/.test(path) || /^\/\d+\/?$/.test(path)) return "profile";
  if (path.startsWith("/hot") || path.startsWith("/search")) return "search";
  if (/^\/\d+\/[A-Za-z0-9]+/.test(path)) return "post";
  return "home";
}

// Same wbicon suffix as cleanWeiboText: "展开c" / "展开全文c".
const EXPAND_CONTROL = /^(?:\.{3}|…)?\s*(?:展开全文|展开|展開全文|展開)[A-Za-z]?\s*$/;

/** Long posts append a "…展开"/"展开全文" control; the full body may load after a click. */
function expandControlOf(element: HTMLElement, quoted: WeiboQuote | null): HTMLElement | null {
  const nodes = Array.from(element.querySelectorAll<HTMLElement>("a, button, span, div, [role='button']"));
  for (const node of nodes) {
    if (quoted?.node.contains(node)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!text || text.length > 10 || !EXPAND_CONTROL.test(text)) continue;
    const owner = node.closest("article");
    if (owner && owner !== element && element.contains(owner)) continue;
    return node.closest<HTMLElement>("a, button, [role='button']") ?? node;
  }
  return null;
}

/** The status header carries "已编辑" / "编辑于 …" when the post was edited. */
const EDITED_LABEL = /(?:^|[\s·•|])(?:已编辑|已編輯|编辑于|編輯於|修改于|修改於|更新于|更新於|重新编辑|重新編輯)/;

/**
 * Look for the edit marker only in the header, never in the caption or the
 * quoted post. The header sits before the `_text_` body node in document
 * order, so stop once the walk reaches the body.
 */
function hasEditedLabel(element: HTMLElement, quoted: WeiboQuote | null): boolean {
  const body = bodyNodeOf(element, quoted);
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent) continue;
    if (parent.closest("script, style, noscript, template")) continue;
    if (quoted?.node.contains(parent)) continue;
    if (body && (parent === body || body.contains(parent))) break;
    const raw = normalizeWhitespace(node.textContent ?? "");
    if (!raw || raw.length > 60 || /[。！？!?]/.test(raw)) continue;
    if (EDITED_LABEL.test(raw)) return true;
  }
  return false;
}

/** Language the status text itself declares: its own `lang`, a tagged child, or an ancestor. */
function langOf(element: HTMLElement): string | undefined {
  const valid = (raw: string | null | undefined): string | undefined => {
    const tag = (raw ?? "").trim().replace(/_/g, "-");
    return tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
  };
  const candidates: Array<string | null | undefined> = [element.getAttribute("lang")];
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[lang]")).slice(0, 12)) {
    // Player chrome declares its own UI language (Weibo's video-js sets
    // lang="zh-cn"); that is not the status text's declared language.
    if (node.closest(".video-js, .xgplayer, [class*='vjs-'], [class*='xgplayer']")) continue;
    candidates.push(node.getAttribute("lang"));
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

/**
 * Weibo puts the video length on the player chrome: a "00:10" line right
 * before the "<count>次观看" overlay, or a duration badge in the player itself.
 * Only clock-shaped single lines next to playback/viewer cues count — caption
 * text (e.g. a "12:30" meeting time) must not turn into a duration.
 */
function durationOf(element: HTMLElement, quoted: WeiboQuote | null): number | undefined {
  // 1. Loaded media metadata is language-neutral and authoritative.
  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    const seconds = Number(video.duration);
    if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds);
  }
  // 2. A dedicated duration/time-display class needs no unit word. The live
  // desktop player uses a module-hashed `_dur_` badge inside `_videoBox_`
  // (`<div class="_dur_12xiz_50"><span>03:14</span></div>`).
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(
      '[class*="duration"], [class*="Duration"], [class*="video-time"], [class*="videoTime"], [class*="time-display"], [class*="timeDisplay"], [aria-label*="时长"], [aria-label*="時長"], [class*="_dur_"]',
    ),
  )) {
    if (quoted?.node.contains(node)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!text || text.length > 40) continue;
    const pair = /^(\d{1,2}:\d{2}(?::\d{2})?)\s*\/\s*(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(text);
    const value = pair ? clockSeconds(pair[2]!) : clockSeconds(text);
    if (value !== undefined && value > 0) return value;
  }
  // 3. Last resort: a clock line next to playback/viewer words. This is the
  // only branch that needs localized vocabulary.
  const lines = normalizeWhitespace(visibleBodyOf(element, quoted))
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const pair = /^(\d{1,2}:\d{2}(?::\d{2})?)\s*\/\s*(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(line);
    const value = pair ? clockSeconds(pair[2]!) : clockSeconds(line);
    if (value === undefined || value === 0) continue;
    const prev = lines[index - 1] ?? "";
    const next = lines[index + 1] ?? "";
    if (
      /^(?:播放视频|播放視頻|播放|视频|視頻)$/.test(prev) ||
      /(?:观看|觀看|播放|播放量)$/.test(next) ||
      /^(?:回放|直播中)/.test(prev)
    ) {
      return value;
    }
  }
  return undefined;
}

/**
 * Weibo renders the posting client as a `_source_` div inside the status
 * header ("来自 iPhone客户端", "来自 微博视频号"). It is header chrome: a
 * caption or a quoted post may also say "来自 …", but only the outer status
 * header's own source div is evidence of the posting client.
 */
const SOURCE_LABEL = /^(?:(?:来自|來自|发布于|發佈於)\s*|(?:(?:from|via|posted via|posted from)\b\s*:?\s*))/i;

function sourceOf(element: HTMLElement, quoted: WeiboQuote | null): string | undefined {
  for (const node of Array.from(element.querySelectorAll<HTMLElement>('[class*="_source_"]'))) {
    if (quoted?.node.contains(node)) continue;
    const header = node.closest<HTMLElement>("header");
    if (!header || !element.contains(header)) continue;
    const owner = header.closest("article");
    if (owner && owner !== element && element.contains(owner)) continue;
    const text = normalizeWhitespace(node.textContent || node.getAttribute("title") || "");
    // The `_source_` class is also reused for the follower-count badge
    // ("<count>人关注了TA") in the header's `_from_` row. Only a value that
    // actually reads like a posting-client label is a source; do not store
    // the follower badge as one.
    if (!text || !SOURCE_LABEL.test(text)) continue;
    return text.slice(0, 80);
  }
  // s.weibo.com cards have no `_source_` node: the posting client is the
  // trailing anchor of the alternate `div.from` header, after the timestamp
  // permalink ("今天12:23 来自 微博视频号"). Only do this for a real feed-list
  // item, so an unrelated "from" row can never be mistaken for a source.
  if (element.matches('[action-type="feed_list_item"]')) {
    for (const from of Array.from(element.querySelectorAll<HTMLElement>(".from"))) {
      if (quoted?.node.contains(from)) continue;
      const anchors = Array.from(from.querySelectorAll<HTMLAnchorElement>("a[href]"));
      if (anchors.length < 2) continue;
      const text = normalizeWhitespace(anchors[anchors.length - 1]?.textContent ?? "");
      if (text) return `来自 ${text}`.slice(0, 80);
    }
  }
  return undefined;
}

/**
 * The /tv/show page renders its player OUTSIDE the `Detail_wrap` caption
 * container (sibling small-video mounts). `mediaScoped(element)` therefore
 * finds no video URL; read the page-level player instead. The element is a
 * <video src="//f.video.weibocdn.com/…mp4"> with no poster attribute.
 */
function tvVideoMedia(element: HTMLElement): MediaRef[] {
  if (!isWeiboVideoDetailPage(location.href)) return [];
  const media: MediaRef[] = [];
  for (const video of Array.from(element.ownerDocument.querySelectorAll<HTMLVideoElement>("video"))) {
    const raw =
      video.getAttribute("src") ||
      video.querySelector<HTMLSourceElement>("source")?.getAttribute("src") ||
      video.currentSrc ||
      "";
    if (!raw) continue;
    let url: string;
    try {
      url = new URL(raw, location.href).href;
    } catch {
      continue;
    }
    if (!/^https?:/i.test(url) || media.some((item) => item.url === url)) continue;
    const width = Number(video.videoWidth) || undefined;
    const height = Number(video.videoHeight) || undefined;
    media.push({ url, kind: "video", ...(width ? { width } : {}), ...(height ? { height } : {}) });
  }
  return media.slice(0, 4);
}

/** The /tv/show duration is the page-level <video>.duration, not card chrome. */
function tvDuration(element: HTMLElement): number | undefined {
  if (!isWeiboVideoDetailPage(location.href)) return undefined;
  for (const video of Array.from(element.ownerDocument.querySelectorAll<HTMLVideoElement>("video"))) {
    const seconds = Number(video.duration);
    if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds);
  }
  return undefined;
}


export { surfaceOf, EXPAND_CONTROL, expandControlOf, EDITED_LABEL, hasEditedLabel, langOf, clockSeconds, durationOf, sourceOf, tvVideoMedia, tvDuration };
