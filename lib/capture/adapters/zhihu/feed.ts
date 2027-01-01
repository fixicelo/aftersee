import {
  buildDraft,
  DEFAULT_STAT_RULES,
  genericText,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import { detailAnswerId } from "./detail";

const ITEM_SELECTOR = ".Feed[data-za-extra-module]";
/** An answer detail page lives at /question/<qid>/answer/<aid> or /answer/<aid>. */
const DETAIL_ANSWER_PATH = /^\/(?:question\/\d+\/answer|answer)\/(\d+)\/?$/;
/**
 * Zhihu's anti-bot 403 page is a bare JSON payload. It has no feed cards, but
 * this guard makes sure a stray card-like container on an error/login page can
 * never turn its error copy into a captured post.
 */
const BLOCKED_TEXT = /您当前请求存在异常|暂时限制本次访问|请求存在异常|安全验证|请完成验证|40362/;

type ZhihuPageKind =
  | "answer-detail"
  | "question"
  | "article"
  | "pin"
  | "zvideo"
  | "search"
  | "profile"
  | "hot"
  | "feed";

interface ZhihuPage {
  kind: ZhihuPageKind;
  /** Question id on a /question/<qid> detail page. */
  id?: string;
  answerId?: string;
}

/**
 * The current-year Zhihu web app uses a different container per surface: `.Feed`
 * cards on the home feed, `.AnswerItem` on a question page, an
 * `article.Post-Main` for a Zhuanlan column article, `.PinItem` for a pin,
 * `.ZVideo` for a zvideo, `.SearchResult-Card` for search results,
 * `.ContentItem` on a profile and `.HotItem` on the hot list.
 * `data-za-extra-module` is not present on the detail surfaces, so the URL
 * decides which surface we are on.
 */
function pageOf(href: string): ZhihuPage {
  let path = "/";
  try {
    path = new URL(href, "https://www.zhihu.com").pathname;
  } catch {
    return { kind: "feed" };
  }
  const answerId = detailAnswerId(href);
  if (answerId) return { kind: "answer-detail", answerId };
  const question = path.match(/^\/question\/(\d+)\/?$/);
  if (question) return { kind: "question", id: question[1]! };
  if (/^\/p\/\d+\/?$/.test(path)) return { kind: "article" };
  if (/^\/pin\/\d+\/?$/.test(path)) return { kind: "pin" };
  if (/^\/zvideo\/\d+\/?$/.test(path)) return { kind: "zvideo" };
  if (/^\/search(?:\/|$)/.test(path)) return { kind: "search" };
  if (/^\/people\//.test(path)) return { kind: "profile" };
  if (/^\/hot(?:\/|$)/.test(path)) return { kind: "hot" };
  return { kind: "feed" };
}

type ZhihuListKind = Exclude<ZhihuPageKind, "feed" | "answer-detail">;

const PAGE_ITEM_SELECTOR: Record<ZhihuListKind, string> = {
  question: ".AnswerItem",
  article: "article",
  pin: ".PinItem",
  zvideo: ".ZVideo",
  search: ".SearchResult-Card",
  profile: ".ContentItem",
  hot: ".HotItem",
};

function outermost(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(ITEM_SELECTOR));
}

/** Collect `selector` under root, including root itself when it matches. */
function collectIncludingRoot(root: ParentNode, selector: string): HTMLElement[] {
  const listed: HTMLElement[] = [];
  if (root instanceof HTMLElement && root.matches(selector)) listed.push(root);
  for (const node of Array.from(root.querySelectorAll<HTMLElement>(selector))) listed.push(node);
  return listed.filter((item) => !listed.some((other) => other !== item && other.contains(item)));
}

/** An error page or login wall has no real title/body; a genuine card always does. */
function isBlockedPage(element: HTMLElement): boolean {
  const text = normalizeWhitespace(element.innerText || element.textContent || "");
  if (!BLOCKED_TEXT.test(text)) return false;
  if (element.querySelector("h2, .RichText, .AnswerItem, .ContentItem")) return false;
  return true;
}

interface ZhihuCard {
  feed_id?: string;
  content?: { type?: string; token?: string };
}

function cardOf(element: HTMLElement): ZhihuCard | null {
  const raw = element.getAttribute("data-za-extra-module");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { card?: ZhihuCard };
    return parsed.card ?? null;
  } catch {
    return null;
  }
}

/**
 * Recommendation and follow cards frequently render no author row at all —
 * the writer is only carried in the card's `data-zop` payload (e.g.
 * `{"authorName":"Example Author",…}` on the answer's `.ContentItem`). Read it as a
 * fallback so those captures are not stamped "Unknown".
 */
function zopOf(element: Element): Record<string, unknown> | null {
  const node = element.matches("[data-zop]") ? element : element.querySelector<HTMLElement>("[data-zop]");
  const raw = node?.getAttribute("data-zop");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripAuthorPrefix(body: string, name: string): string {
  if (!body || !name || name === "Unknown") return body;
  return body.replace(new RegExp(`^${escapeRegExp(name)}\\s*[：:]\\s*`), "");
}

function authorOf(element: HTMLElement) {
  // The first people link on an article is usually the avatar <a> and has no
  // text; taking it made the author fall back to "Unknown". Prefer a link
  // that actually names the person, then fall back to the first people link.
  const links = Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/people/"]'));
  const link =
    links.find((anchor) => {
      const text = normalizeWhitespace(anchor.textContent ?? "");
      return text.length > 0 && text.length <= 80;
    }) ?? links[0];
  const handle = link?.href.match(/\/people\/([^/?#]+)/)?.[1];
  const zopName = normalizeWhitespace(String(zopOf(element)?.authorName ?? ""));
  const linkName = normalizeWhitespace(link?.textContent ?? "");
  const avatarNode = element.querySelector<HTMLImageElement>(
    'img.Avatar, [class*="Avatar"] img, img[class*="avatar" i], a[href*="/people/"] img',
  );
  return {
    name: linkName || zopName || "Unknown",
    handle: handle ? decodeURIComponent(handle) : undefined,
    url: handle ? `https://www.zhihu.com/people/${handle}` : undefined,
    avatar: safeHttpUrl(avatarNode?.currentSrc || avatarNode?.src) ?? undefined,
    id: handle ? decodeURIComponent(handle) : undefined,
  };
}

/* ------------------------------------------------------------------------- */
/* Feed                                                                      */
/* ------------------------------------------------------------------------- */

/** Feed card title lives in the h2 above the answer excerpt. */
function feedTitleOf(element: HTMLElement): string {
  return normalizeWhitespace(element.querySelector("h2")?.textContent ?? "");
}

function feedBodyOf(element: HTMLElement): string {
  return normalizeWhitespace(element.querySelector<HTMLElement>(".RichText")?.innerText ?? "");
}

function kindOf(card: ZhihuCard | null): "article" | "video" | "post" | null {
  const type = card?.content?.type ?? "";
  if (type === "Article" || type === "ColumnArticle") return "article";
  if (type === "Zvideo" || type === "Video") return "video";
  if (type) return "post";
  return null;
}

function surfaceOf(href: string): Surface {
  let path = "/";
  try {
    path = new URL(href).pathname;
  } catch {
    path = "/";
  }
  if (/\/(?:answer|p|pin|zvideo)\//.test(path) && !/^\/people\//.test(path)) return "post";
  if (/^\/question\/\d+\/?$/.test(path)) return "post";
  if (/^\/people\//.test(path)) return "profile";
  if (/\/search/.test(path)) return "search";
  if (/^\/hot(?:\/|$)/.test(path)) return "explore";
  return "home";
}


export { feedTitleOf, feedBodyOf, kindOf, surfaceOf };
