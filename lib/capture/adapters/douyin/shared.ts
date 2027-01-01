import { normalizeWhitespace } from "../../../text";

const FEED_SELECTOR = '[data-e2e="feed-item"]';
/**
 * A dedicated video page marks the whole post with `video-detail`; detail
 * metadata lives in `detail-video-info`. Detail modals (no dedicated page) use
 * a `feed-item` inside a portal/dialog instead, so keep both entry points.
 */
const DETAIL_SELECTOR = '[data-e2e="video-detail"], [data-e2e="detail-video-info"]';
/**
 * Jingxuan cards are not anchors: they expose `data-aweme-id` and `href` on
 * inner divs. Search results are `search-result-card`s inside a
 * `#waterfall_item_<aweme id>` wrapper — no anchor and no data attribute, so
 * the wrapper both marks the card and carries its id (see links.ts).
 */
const CARD_SELECTOR =
  '[data-aweme-id], .discover-video-card-item, [data-e2e="video-card"], [data-e2e="feed-card"], [class*="videoCardContainer"], [class*="video-card-item"], .search-result-card, [id^="waterfall_item_"]';

const LOGIN_TEXT = /登录后免费畅享高清视频|扫码登录|验证码登录|密码登录|登录即代表同意/;
const PURE_COUNT = /^\d[\d,]*(?:\.\d+)?\s*(?:[万萬千亿億wWkK])?\+?$/;
const DURATION_LINE = /^\d{1,2}:\d{2}(?::\d{2})?$/;
const DATE_LINE =
  /^(?:刚刚|剛剛|今天(?:\s*\d{1,2}:\d{2})?|昨天(?:\s*\d{1,2}:\d{2})?|前天(?:\s*\d{1,2}:\d{2})?|\d+\s*(?:秒|秒钟|分钟|分鐘|小时|小時|天|周|週)前|\d{1,2}\s*月\s*\d{1,2}\s*日(?:\s*\d{1,2}:\d{2})?|\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?(?:\s+\d{1,2}:\d{2})?|\d{1,2}[-/]\d{1,2}(?:\s+\d{1,2}:\d{2})?)$/;
const ISO_DATE_LINE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const DATE_LABEL_PREFIX =
  /^(?:发布时间|發布時間|发布日期|發布日期|编辑于|編輯於|修改于|修改於|更新于|更新於|发布于|發布於|发表于|發表於|已编辑|已編輯|重新编辑|重新編輯)\s*[：:]?\s*/;

function stripDateLabelPrefix(line: string): string {
  return line.trim().replace(DATE_LABEL_PREFIX, "").trim();
}

function isDateLine(line: string): boolean {
  return DATE_LINE.test(line) || ISO_DATE_LINE.test(line);
}

function scopedQuery(root: ParentNode, selector: string): HTMLElement[] {
  const found = Array.from(root.querySelectorAll<HTMLElement>(selector));
  if (root instanceof HTMLElement && root.matches(selector)) found.unshift(root);
  return found;
}

/** Keep only the outermost of a candidate set (cards can contain other cards' nodes). */
function outermostWithin(items: HTMLElement[]): HTMLElement[] {
  const unique = Array.from(new Set(items));
  return unique.filter((item) => !unique.some((other) => other !== item && other.contains(item)));
}

function innerTextOf(node: HTMLElement | null | undefined): string {
  if (!node) return "";
  return normalizeWhitespace(node.innerText || node.textContent || "");
}

function innerTextLines(element: HTMLElement): string[] {
  return (element.innerText || element.textContent || "")
    .split(/\n+/)
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean);
}

function cleanDouyinText(raw: string): string {
  return normalizeWhitespace(raw)
    .replace(/\s*(?:\.{3}|…)*\s*(?:展开全文|展开|展開全文|展開|收起)\s*$/g, "")
    .trim();
}

/** "已编辑" / "编辑于 …" markers the post header can show when the video was edited. */
const EDITED_LABEL = /(?:^|[\s·•|])(?:已编辑|已編輯|重新编辑|重新編輯|编辑于|編輯於|修改于|修改於|更新于|更新於)/;

/** Language the post declares: its own `lang`, a tagged child, or an ancestor. */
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

function editedOf(element: HTMLElement): boolean {
  const explicit = element.matches('[data-e2e="detail-video-publish-time"]')
    ? element
    : element.querySelector<HTMLElement>('[data-e2e="detail-video-publish-time"]');
  if (explicit && EDITED_LABEL.test(normalizeWhitespace(explicit.textContent ?? ""))) return true;
  for (const line of innerTextLines(element)) {
    const candidate = line.replace(/^[·•]\s*/, "").trim();
    if (!candidate || candidate.length > 40 || /[。！？!?]/.test(candidate)) continue;
    if (/^(?:已编辑|已編輯|重新编辑|重新編輯)$/.test(candidate)) return true;
    if (/^(?:编辑于|編輯於|修改于|修改於|更新于|更新於)\s*[:：]?\s*\d{1,4}/.test(candidate)) return true;
  }
  return false;
}

function detailInfoOf(element: HTMLElement): HTMLElement | null {
  if (element.matches('[data-e2e="detail-video-info"]')) return element;
  return element.querySelector<HTMLElement>('[data-e2e="detail-video-info"]');
}

export {
  FEED_SELECTOR,
  DETAIL_SELECTOR,
  CARD_SELECTOR,
  LOGIN_TEXT,
  PURE_COUNT,
  DURATION_LINE,
  DATE_LINE,
  ISO_DATE_LINE,
  stripDateLabelPrefix,
  isDateLine,
  scopedQuery,
  outermostWithin,
  innerTextOf,
  innerTextLines,
  cleanDouyinText,
  EDITED_LABEL,
  langOf,
  editedOf,
  detailInfoOf,
};
