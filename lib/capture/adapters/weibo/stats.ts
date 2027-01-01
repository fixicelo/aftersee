import { parseCompactCount } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { PostStats } from "../../../types";
import { PURE_COUNT } from "./time";
import type { WeiboQuote } from "./text";
import { inNestedQuote } from "./links";

function parseBareCount(raw: string | null | undefined): number | undefined {
  const text = normalizeWhitespace(raw ?? "").replace(/\s+/g, "");
  if (!text || !PURE_COUNT.test(text)) return undefined;
  // "0,2,7" is the action bar's ordered (reposts, comments, reactions)
  // triplet, not one number whose commas happen to be missing groups of
  // three. parseCompactCount would strip the commas and return 27.
  const base = text.replace(/[万萬千kKwW亿億+]+$/, "");
  if (base.includes(",") && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(base)) return undefined;
  return parseCompactCount(text);
}

function statsExcluded(node: HTMLElement, quoted: WeiboQuote | null): boolean {
  if (quoted?.node.contains(node)) return true;
  if (node.closest('[class*="_text_"], .wbpro-feed-content')) return true;
  if (node.closest('[class*="_time_"], [class*="_name_"], [class*="_nick_"], [class*="avatar"], [class*="Avatar"]')) return true;
  if (
    node.closest(
      '[class*="view-count"], [class*="viewCount"], [class*="play-count"], [class*="playCount"], [class*="read-count"], [class*="readCount"], [class*="video-info"], [class*="videoInfo"], [class*="duration"], [class*="_plusInfo_"], [class*="_dur_"]',
    )
  ) {
    return true;
  }
  const around = normalizeWhitespace(
    [node.previousSibling?.textContent ?? "", node.textContent ?? "", node.nextSibling?.textContent ?? ""].join(" "),
  );
  if (around.length <= 40 && /观看|觀看|播放|阅读|閱讀|\bviews?\b/i.test(around)) return true;
  return false;
}

/**
 * Weibo renders the action bar as icon + bare number: repost, comment, like.
 * There are no labels beside those counts, so statsFromVisible cannot see
 * them. Walk the text nodes of the status and take the last three standalone
 * numbers in DOM order (body/time/author/view-count nodes are excluded).
 */
function bareStats(element: HTMLElement, quoted: WeiboQuote | null): PostStats | undefined {
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const values: number[] = [];
  let current = walker.nextNode();
  while (current) {
    const parent = current.parentElement;
    const value = parseBareCount(current.nodeValue);
    if (parent && value !== undefined && !statsExcluded(parent, quoted)) values.push(value);
    current = walker.nextNode();
  }
  if (values.length < 3) return undefined;
  const [reposts, comments, reactions] = values.slice(-3) as [number, number, number];
  return { reactions, comments, reposts };
}

type CounterField = "reposts" | "comments" | "reactions";
const COUNTER_FIELDS: CounterField[] = ["reposts", "comments", "reactions"];

/** Current Weibo feed puts the ordered action counts in one aria-label. */
const STAT_TRIPLE = /^\s*(\d+)\s*[,，]\s*(\d+)\s*[,，]\s*(\d+)\s*$/;

function statTripleOf(raw: string): [number, number, number] | null {
  const match = STAT_TRIPLE.exec(normalizeWhitespace(raw));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function counterFieldOfLabel(raw: string): CounterField | null {
  const text = raw.trim();
  if (!text) return null;
  const families = [
    [/(?:转发|轉發|reposts?|retweets?|轉貼|转贴)/i, "reposts"] as const,
    [/(?:评论|評論|comments?|replies?|reply)/i, "comments"] as const,
    [/(?:点赞|點讚|赞|讚|likes?|reactions?)/i, "reactions"] as const,
  ];
  const hits = families.filter(([pattern]) => pattern.test(text)).map(([, field]) => field);
  return hits.length === 1 ? hits[0]! : null;
}

/** Only nodes of the action bar may contribute repost/comment/like counts. */
function actionStatsExcluded(node: HTMLElement, element: HTMLElement, quoted: WeiboQuote | null): boolean {
  if (quoted?.node.contains(node)) return true;
  if (inNestedQuote(node, element)) return true;
  if (node.closest('[class*="_text_"], .wbpro-feed-content')) return true;
  if (node.closest('[class*="_time_"], [class*="_name_"], [class*="_nick_"], [class*="avatar"], [class*="Avatar"]')) {
    return true;
  }
  return false;
}

/**
 * "转发 <reposts> 评论 <comments> 赞 <reactions>" style labels (and aria-label variants). A bare
 * single-label pair is accepted only at the start of the string: in
 * "转发 评论 3" the 3 belongs to the like item, not to 评论.
 */
function labeledStatsOf(raw: string): PostStats | null {
  const text = normalizeWhitespace(raw);
  if (!text || text.length > 120) return null;
  const out: PostStats = {};
  const pattern =
    /(转发|轉發|reposts?|retweets?|评论|評論|comments?|replies?|点赞|點讚|赞|讚|likes?|reactions?)\s*[:：]?\s*(\d[\d,]*(?:\.\d+)?\s*[万萬千kKwW亿億]?\+?)/gi;
  let matches = 0;
  let firstIndex = -1;
  for (const match of text.matchAll(pattern)) {
    if (matches === 0) firstIndex = match.index ?? 0;
    matches += 1;
    const field = counterFieldOfLabel(match[1]!);
    if (!field || out[field] !== undefined) continue;
    const value = parseCompactCount(match[2]!);
    if (value !== undefined && value > 0) out[field] = value;
  }
  if (matches < 2 && !(matches === 1 && firstIndex === 0)) return null;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Weibo renders the action bar as an icon plus a bare number, and hides the
 * number when the count is zero. Identify each action by its own button rather
 * than looking for "some number near a label" (which walked across
 * "转发 评论 3" and assigned 3 to both reposts and comments).
 */
function fieldOfActionNode(node: HTMLElement): CounterField | null {
  // s.weibo.com's alternate action bar marks each anchor with `action-type`.
  // When a count is not rendered yet the anchor only shows its label (e.g.
  // "评论"), so the bare-number fallback cannot infer the field order; the
  // attribute still identifies the button structurally.
  const actionType = node.getAttribute("action-type") ?? "";
  if (actionType === "feed_list_forward") return "reposts";
  if (actionType === "feed_list_comment") return "comments";
  if (actionType === "feed_list_like") return "reactions";
  // Structural class hints first: `toolbar_retweet`, `toolbar_comment` and
  // `woo-like` stay the same when the interface language — and therefore the
  // aria-label text — is translated.
  const cls = node.getAttribute("class") ?? "";
  if (/(?:^|[_\-\s])toolbar[_-]?retweet(?:$|[_\-\s])|(?:^|[_\-\s])repost(?:s|btn|button)?(?:$|[_\-\s])/i.test(cls)) {
    return "reposts";
  }
  if (/(?:^|[_\-\s])toolbar[_-]?comment(?:$|[_\-\s])/i.test(cls)) return "comments";
  if (/(?:^|[_\-\s])(?:woo-like|like|likecount|like_count|likes?)(?:$|[_\-\s])/i.test(cls)) {
    return "reactions";
  }
  const attrs = ["aria-label", "title"]
    .map((name) => normalizeWhitespace(node.getAttribute(name) ?? ""))
    .filter(Boolean);
  for (const raw of attrs) {
    if (raw.length > 32) continue;
    const field = counterFieldOfLabel(raw);
    if (field) return field;
  }
  const text = normalizeWhitespace(node.textContent ?? "");
  if (text && text.length <= 12) {
    const stripped = text.replace(/\d[\d,.]*\s*[万萬千kKwW亿億]?\+?/g, "").trim();
    const field = counterFieldOfLabel(stripped);
    if (field) return field;
  }
  return null;
}

function countOfActionNode(node: HTMLElement): number | undefined {
  const raws = [
    ...["aria-label", "title"].map((name) => node.getAttribute(name) ?? ""),
    node.textContent ?? "",
  ];
  for (const raw of raws) {
    const text = normalizeWhitespace(raw);
    if (!text || text.length > 32) continue;
    const numbers = Array.from(text.matchAll(/\d[\d,]*(?:\.\d+)?\s*[万萬千kKwW亿億]?\+?/g)).map(
      (match) => match[0],
    );
    if (numbers.length !== 1) continue;
    const value = parseCompactCount(numbers[0]!);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Current Weibo feed/detail action bars identify the field only through the
 * icon's own class token: `<i class="woo-font woo-font--retweet">` with the
 * bare count in the wrapping item. The icon has no numeric text of its own,
 * and the wrapper matches none of the button/anchor/class selectors above.
 * Read the field from the icon and its count from the nearest small ancestor
 * that holds exactly this icon. Stop once an ancestor spans multiple action
 * icons (the bar itself) or exceeds the short-count budget.
 */
const ACTION_ICON_SELECTOR =
  '[class*="woo-font--retweet"], [class*="woo-font--comment"], [class*="woo-font--like"], [class*="star-font--retweet"], [class*="star-font--comment"], [class*="star-font--like"]';

function fieldOfActionIcon(node: HTMLElement): CounterField | null {
  const tokens = new Set((node.getAttribute("class") ?? "").split(/\s+/));
  if (tokens.has("woo-font--retweet") || tokens.has("star-font--retweet")) return "reposts";
  if (tokens.has("woo-font--comment") || tokens.has("star-font--comment")) return "comments";
  if (tokens.has("woo-font--like") || tokens.has("star-font--like")) return "reactions";
  return null;
}

function iconCountOfActionNode(
  icon: HTMLElement,
  element: HTMLElement,
  quoted: WeiboQuote | null,
): number | undefined {
  let node = icon.parentElement;
  while (node && node !== element) {
    if (actionStatsExcluded(node, element, quoted)) return undefined;
    // An action bar / row spanning several icons cannot attribute a number to
    // this field. The inner action item holds exactly one icon.
    if (node.querySelectorAll<HTMLElement>(ACTION_ICON_SELECTOR).length !== 1) break;
    if (normalizeWhitespace(node.textContent ?? "").length > 32) break;
    const count = countOfActionNode(node);
    if (count !== undefined) return count;
    node = node.parentElement;
  }
  return undefined;
}

const VIEW_COUNT = /(\d[\d,]*(?:\.\d+)?\s*[万萬千kKwW亿億]?)\s*(?:次|人)?\s*(?:观看|觀看|播放量|views?)/gi;

const VIEW_HINT_SELECTOR =
  '[class*="view-count"], [class*="viewCount"], [class*="play-count"], [class*="playCount"], [class*="read-count"], [class*="readCount"], [class*="_videoBox_"] [class*="_plusInfo_"]';

/**
 * A dedicated viewer-count node carries its number in any language. Reading
 * the number by shape from `[class*=view-count]` removes the need for the
 * unit word (`次观看`, `views`, `回再生`). Weibo's current video player puts
 * the same number in a module-hashed `_plusInfo_` node inside `_videoBox_`
 * (`<div class="_plusInfo_12xiz_71">3310次观看</div>`), which is the live
 * shape that the generic hint class misses.
 */
function hintedViewCount(node: HTMLElement): number | undefined {
  const text = normalizeWhitespace(node.textContent ?? "");
  if (!text || text.length > 40) return undefined;
  const match = text.match(/\d[\d,]*(?:\.\d+)?\s*[万萬千kKwW亿億]?/);
  if (!match) return undefined;
  return parseCompactCount(match[0]);
}

/**
 * "<count>次观看" / "<count>次观看" / "直播中<count>观看" / "<view-count> replay" can sit
 * outside the `_text_` body (video overlay, player info). Walk all visible
 * text of the card except the quoted block, and its aria-label/title values.
 */
function viewsOf(element: HTMLElement, quoted: WeiboQuote | null): number | undefined {
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const parent = current.parentElement;
    if (!parent) continue;
    if (parent.closest("script, style, noscript, template")) continue;
    if (quoted?.node.contains(parent) || inNestedQuote(parent, element)) continue;
    const value = normalizeWhitespace(current.nodeValue ?? "");
    if (value) parts.push(value);
  }
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("[aria-label], [title]"),
  )) {
    if (quoted?.node.contains(node) || inNestedQuote(node, element)) continue;
    for (const attr of ["aria-label", "title"]) {
      const value = normalizeWhitespace(node.getAttribute(attr) ?? "");
      if (value) parts.push(value);
    }
  }
  for (const attr of ["aria-label", "title"]) {
    const value = normalizeWhitespace(element.getAttribute(attr) ?? "");
    if (value) parts.push(value);
  }
  let hinted: number | undefined;
  for (const node of Array.from(element.querySelectorAll<HTMLElement>(VIEW_HINT_SELECTOR))) {
    if (quoted?.node.contains(node) || inNestedQuote(node, element)) continue;
    const value = hintedViewCount(node);
    if (value !== undefined && value > 0 && (hinted === undefined || value > hinted)) hinted = value;
  }
  // The dedicated count node is the view count, in any language. A view count
  // quoted in prose (or a stale aria-label) must not override the structured
  // player chrome; lexical parsing is only the fallback when no hint exists.
  if (hinted !== undefined) return hinted;
  let best: number | undefined;
  for (const part of parts) {
    for (const match of part.matchAll(VIEW_COUNT)) {
      const value = parseCompactCount(match[1]!);
      if (value !== undefined && (best === undefined || value > best)) best = value;
    }
  }
  return best;
}

/**
 * Weibo stats, from most to least authoritative:
 *  1. the action bar aria-label ordered triplet ("0,2,7");
 *  2. explicit label+number text/aria-label ("转发 <reposts> 评论 <comments> 赞 <reactions>");
 *  3. each action item's own label + number;
 *  4. the bare last-three-numbers fallback.
 * Zeros are omitted rather than stored as 0, matching the DOM's omitted count.
 */
function weiboStats(element: HTMLElement, quoted: WeiboQuote | null): PostStats | undefined {
  const stats: PostStats = {};
  const views = viewsOf(element, quoted);
  if (views !== undefined) stats.views = views;

  const attrs: string[] = [];
  const allNodes = [element, ...Array.from(element.querySelectorAll<HTMLElement>("*"))];
  for (const node of allNodes) {
    if (node !== element && (quoted?.node.contains(node) || inNestedQuote(node, element))) continue;
    for (const attr of ["aria-label", "title"]) {
      const value = normalizeWhitespace(node.getAttribute(attr) ?? "");
      if (value) attrs.push(value);
    }
  }
  for (const value of attrs) {
    const triple = statTripleOf(value);
    if (!triple) continue;
    const [reposts, comments, reactions] = triple;
    if (reposts > 0) stats.reposts = reposts;
    if (comments > 0) stats.comments = comments;
    if (reactions > 0) stats.reactions = reactions;
    return Object.keys(stats).length > 0 ? stats : undefined;
  }

  const actionTexts: string[] = [];
  const textNodes = Array.from(
    element.querySelectorAll<HTMLElement>(
      "button, [role='button'], a, footer, [class*='toolbar'], [class*='Toolbar'], [class*='like'], [class*='Like'], [class*='count'], [class*='Count'], [class*='stat'], [class*='Stat']",
    ),
  );
  for (const node of textNodes) {
    if (actionStatsExcluded(node, element, quoted)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (text && text.length <= 80) actionTexts.push(text);
  }

  // A comma-free / text-form triplet is accepted only from short stat nodes.
  for (const value of actionTexts) {
    const triple = statTripleOf(value);
    if (!triple) continue;
    const [reposts, comments, reactions] = triple;
    if (reposts > 0) stats.reposts = reposts;
    if (comments > 0) stats.comments = comments;
    if (reactions > 0) stats.reactions = reactions;
    return Object.keys(stats).length > 0 ? stats : undefined;
  }

  for (const raw of [...attrs, ...actionTexts]) {
    const labeled = labeledStatsOf(raw);
    if (!labeled) continue;
    for (const field of COUNTER_FIELDS) {
      if (stats[field] === undefined && labeled[field] !== undefined) stats[field] = labeled[field];
    }
  }

  const actionNodes = Array.from(
    element.querySelectorAll<HTMLElement>(
      "button, [role='button'], a, [class*='toolbar'], [class*='Toolbar'], [class*='like'], [class*='Like']",
    ),
  );
  for (const node of actionNodes) {
    if (actionStatsExcluded(node, element, quoted)) continue;
    const field = fieldOfActionNode(node);
    if (!field || stats[field] !== undefined) continue;
    const count = countOfActionNode(node);
    if (count !== undefined && count > 0) stats[field] = count;
  }

  for (const icon of Array.from(element.querySelectorAll<HTMLElement>(ACTION_ICON_SELECTOR))) {
    if (actionStatsExcluded(icon, element, quoted)) continue;
    const field = fieldOfActionIcon(icon);
    if (!field || stats[field] !== undefined) continue;
    const count = iconCountOfActionNode(icon, element, quoted);
    if (count !== undefined && count > 0) stats[field] = count;
  }

  const bare = bareStats(element, quoted);
  if (bare) {
    for (const field of COUNTER_FIELDS) {
      if (stats[field] === undefined && bare[field] !== undefined) stats[field] = bare[field];
    }
  }
  return Object.keys(stats).length > 0 ? stats : undefined;
}

const VIDEO_CHROME_LINE =
  /^(?:播放视频|播放視頻|播放|视频|視頻|\d{1,2}(?::\d{2}){1,2}|[\d.,]+\s*[万萬千亿億wWkK]?\s*次?(?:观看|觀看|播放|播放量))$/;

/**
 * UI labels Weibo injects into the body text. "内容为转载" is a reprint badge,
 * "收起" is the collapse control, "直播中<count>观看" / "<view-count> replay" are the
 * live/replay viewer overlays whose count is already stored as `stats.views`,
 * and "+3" is the album overlay Weibo appends as the number of extra photos.
 */
const WEIBO_UI_LINE =
  /^(?:收起|內容為轉載|内容为转载|(?:直播中|回放)(?:\s*[\d.,]+\s*[万萬千亿億wWkK]?\s*次?(?:观看|觀看))?|\+\s*\d+)$/;

/**
 * Chrome of Weibo's video player. The fullscreen hint is the one that leaked
 * into stored posts: "按【Esc】退出网页全屏模式". It is never a caption, even
 * when it is the only text in the `_text_` node.
 */
const PLAYER_CHROME_INLINE = /按\s*[【\[（(]?\s*esc\s*[】\]）)]?\s*退出(?:网页)?全屏(?:模式)?/gi;
const PLAYER_CHROME_LINE =
  /^(?:按\s*[【\[（(]?\s*esc\s*[】\]）)]?\s*退出(?:网页)?全屏(?:模式)?|退出(?:网页)?全屏(?:模式)?|网页全屏|进入全屏|全屏(?:播放|观看)?|播放视频|播放視頻|重新播放|重播|暂停|暂停播放|继续播放|播放中|倍速|自动连播|连播|清晰度|画质|音量|静音|视频加载中|视频缓冲中|加载中|加载失败|点击播放|点击重播|点击取消静音|取消静音|开启声音|打开声音)$/i;

/** Copy only the video.js player/modal renders — never a post caption. */
const PLAYER_MODAL_TEXT = /Video Player is loading|This is a modal window|Beginning of dialog window|按住画面可移动小窗/;

/** Drop Weibo's "…展开" marker, video chrome lines and the fullscreen hint. */

export { parseBareCount, statsExcluded, bareStats, COUNTER_FIELDS, STAT_TRIPLE, statTripleOf, counterFieldOfLabel, actionStatsExcluded, labeledStatsOf, fieldOfActionNode, countOfActionNode, VIEW_COUNT, VIEW_HINT_SELECTOR, hintedViewCount, viewsOf, weiboStats, VIDEO_CHROME_LINE, WEIBO_UI_LINE, PLAYER_CHROME_INLINE, PLAYER_CHROME_LINE, PLAYER_MODAL_TEXT };
export type { CounterField };
