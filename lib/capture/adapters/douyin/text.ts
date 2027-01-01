import { normalizeWhitespace } from "../../../text";
import {
  DURATION_LINE,
  LOGIN_TEXT,
  PURE_COUNT,
  cleanDouyinText,
  detailInfoOf,
  innerTextLines,
  innerTextOf,
  isDateLine,
  stripDateLabelPrefix,
} from "./shared";

function textOf(element: HTMLElement): string {
  // On a full video page the recommended-video descriptions also live inside
  // the page; the post's own title/desc sits in `detail-video-info`.
  const scope = detailInfoOf(element) ?? element;
  const parts: string[] = [];
  const add = (raw: string | null | undefined) => {
    const value = cleanDouyinText(raw ?? "");
    if (value.length < 2) return;
    const existing = parts.findIndex(
      (part) => part === value || part.includes(value) || value.includes(part),
    );
    if (existing >= 0) {
      if (value.length > parts[existing]!.length) parts[existing] = value;
      return;
    }
    parts.push(value);
  };

  for (const selector of [
    '[data-e2e="video-desc"]',
    '[data-e2e="video-title"]',
    '[data-feed-ad-click-refer="title"]',
  ]) {
    for (const node of Array.from(scope.querySelectorAll<HTMLElement>(selector))) {
      add(innerTextOf(node));
    }
  }
  for (const node of Array.from(scope.querySelectorAll<HTMLElement>("h1, h3"))) add(innerTextOf(node));
  if (parts.length === 0) {
    for (const selector of ['[class*="video-desc"]', '[class*="videoDesc"]', '[class*="desc"]']) {
      for (const node of Array.from(scope.querySelectorAll<HTMLElement>(selector))) {
        add(innerTextOf(node));
      }
      if (parts.length > 0) break;
    }
  }
  if (parts.length > 0) return parts.join("\n");
  return fallbackTextOf(element);
}

function isChromeLine(line: string): boolean {
  if (LOGIN_TEXT.test(line)) return true;
  if (isDateLine(stripDateLabelPrefix(line))) return true;
  if (/^(?:发布时间|發布時間|发布IP|IP属地|责任编辑|编辑于|发布于)/.test(line)) return true;
  if (
    /^(?:倍速|智能|清屏|连播|听抖音|章节要点(?:[:：].*)?|下一章|展开|展开全文|收起|举报|关注|已关注|下载抖音|打开抖音|登录|登录后.*|扫码登录|验证码登录|密码登录|分享|评论|收藏|点赞|@.+|[·•].*|\d+人共创|\d+个章节|.*粉丝.*|.*获赞.*)$/.test(
      line,
    )
  ) {
    return true;
  }
  if (DURATION_LINE.test(line)) return true;
  if (/^\d{1,2}:\d{2}(?::\d{2})?\s*\/\s*\d{1,2}:\d{2}(?::\d{2})?$/.test(line)) return true;
  if (PURE_COUNT.test(line)) return true;
  return false;
}

/**
 * Last-resort text for layouts without an explicit desc/title node: rebuild
 * from visible lines while dropping player chrome, author/date lines, counts
 * and login-wall copy so those never become post text.
 */
function fallbackTextOf(element: HTMLElement): string {
  const kept = innerTextLines(element).filter((line) => line.length >= 2 && !isChromeLine(line));
  return cleanDouyinText(kept.join("\n"));
}

export { textOf, isChromeLine, fallbackTextOf };
