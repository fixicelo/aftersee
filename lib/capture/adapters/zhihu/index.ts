import {
  auditStructuredDiscovery,
  buildDraft,
  DEFAULT_STAT_RULES,
  discoverWithFallback,
  findCardsByPermalinks,
  genericText,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  structuredItemDiscovery,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { extractMediaScoped } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import { answerIdOf, currentHref, detailAnswerId, detailAnswerIn } from "./detail";
import { surfaceOf } from "./feed";
import { extractAnswerPermalink } from "./pages/answer";
import { extractArticlePage } from "./pages/article";
import { extractHomeCard } from "./pages/home";
import { extractHotListItem } from "./pages/hot";
import { extractPin } from "./pages/pin";
import { extractProfileCard } from "./pages/profile";
import { extractQuestionAnswer } from "./pages/question";
import { extractSearchResult } from "./pages/search";
import { extractZvideoPage } from "./pages/zvideo";
import { applyZhihuInitialState } from "./initial-state";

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

const ZHIHU_CHROME_SELECTOR = [
  "html",
  "body",
  "main",
  "[role='main']",
  "[role='feed']",
  "[role='list']",
  "[role='navigation']",
  "[role='complementary']",
  "header",
  "nav",
  "footer",
  "aside",
  "#root",
  "#app",
  "#__next",
  "#page",
  ".App",
  ".App-main",
  ".Topstory-container",
  ".Topstory-mainColumn",
  ".TopstorySideBar",
  ".Question-mainColumn",
  ".Question-sideColumn",
  ".QuestionAnswer-content",
  ".SearchMain",
  ".Search-container",
  ".SearchResultList",
  ".Profile-main",
  ".ProfileHeader",
  ".ProfileMain",
  ".List",
  ".List-item",
  ".Card",
  ".Card-section",
  ".Recommendations",
  ".Recommendation",
  ".Related",
  ".RelatedRead",
  ".Reward",
].join(", ");

function isZhihuCommentChrome(element: HTMLElement): boolean {
  let current: Element | null = element;
  while (current && current.tagName !== "BODY") {
    const marker = `${current.getAttribute("class") ?? ""} ${current.id ?? ""}`;
    if (/(?:^|[\s_-])(?:Comments?|CommentItem|CommentList|CommentContent|CommentEditor)(?:$|[\s_-])/i.test(marker)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function isZhihuChrome(element: HTMLElement): boolean {
  if (element.matches(ZHIHU_CHROME_SELECTOR) || isZhihuCommentChrome(element)) return true;
  return Boolean(
    element.closest(
      "header, nav, footer, aside, [role='navigation'], [role='complementary'], .Recommendations, .Related, .RelatedRead, .CommentItem, .CommentList, .Comments",
    ),
  );
}

function hasZhihuTitle(element: HTMLElement): boolean {
  return Array.from(
    element.querySelectorAll(
      "h1, h2, h3, .ContentItem-title, [class*='ContentItem-title' i], [class*='QuestionItem-title' i], [class*='Post-Title' i], [class*='Card-title' i]",
    ),
  ).some((node) => (node.textContent ?? "").trim().length > 0);
}

function hasZhihuBody(element: HTMLElement): boolean {
  return Array.from(
    element.querySelectorAll(".RichText, .ztext, [class*='RichText' i], [class*='RichContent' i]"),
  ).some((node) => (node.textContent ?? "").trim().length > 0);
}

/**
 * A renamed list card still carries a title and its post body. Wrappers,
 * navigation, comments and detail-page sidebars are rejected before this is
 * asked, so absence of the surface class cannot promote page furniture.
 */
function isGenericZhihuCard(element: HTMLElement): boolean {
  return (
    element.matches("div, article, section") &&
    !isZhihuChrome(element) &&
    !isBlockedPage(element) &&
    hasZhihuTitle(element) &&
    hasZhihuBody(element)
  );
}

function hasZhihuScopedAnswer(element: HTMLElement, questionId: string): boolean {
  return Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/answer/"]')).some((anchor) => {
    try {
      const path = new URL(anchor.getAttribute("href") ?? "", "https://www.zhihu.com").pathname;
      const match = path.match(/^\/question\/(\d+)\/answer\/\d+\/?$/);
      return match?.[1] === questionId;
    } catch {
      return false;
    }
  });
}

function zhihuFallbackAcceptor(page: ZhihuPage): (element: HTMLElement) => boolean {
  return (element) => {
    if (isZhihuChrome(element) || isBlockedPage(element)) return false;
    if (page.kind === "feed") {
      if (element.matches(ITEM_SELECTOR)) return true;
      if (element.matches(".Feed, [data-za-extra-module]")) return hasZhihuTitle(element) && hasZhihuBody(element);
      return isGenericZhihuCard(element);
    }
    if (page.kind === "question") {
      if (!page.id || !hasZhihuScopedAnswer(element, page.id)) return false;
      if (element.matches(".AnswerItem")) return hasZhihuTitle(element) && hasZhihuBody(element);
      return isGenericZhihuCard(element);
    }
    if (page.kind === "search") {
      if (element.matches(".SearchResult-Card")) return hasZhihuTitle(element) && hasZhihuBody(element);
      return isGenericZhihuCard(element);
    }
    if (page.kind === "profile") {
      if (element.matches(".ContentItem")) return true;
      return isGenericZhihuCard(element);
    }
    return false;
  };
}

function findStructuredZhihuItems(
  root: ParentNode,
  page: ZhihuPage,
): { items: HTMLElement[]; candidates: number; allowFallback: boolean } {
  const pageAnswerId = page.kind === "answer-detail" ? page.answerId ?? null : null;
  if (pageAnswerId) {
    const detail = detailAnswerIn(root, pageAnswerId);
    if (!detail || isBlockedPage(detail)) return { items: [], candidates: detail ? 1 : 0, allowFallback: false };
    const wholePage = root instanceof Document;
    const ownsDetail = root instanceof HTMLElement && (root.contains(detail) || detail.contains(root));
    return { items: wholePage || ownsDetail ? [detail] : [], candidates: 1, allowFallback: false };
  }

  if (page.kind !== "feed") {
    const kind = page.kind as ZhihuListKind;
    const candidates = collectIncludingRoot(root, PAGE_ITEM_SELECTOR[kind]);
    const allowed = kind === "question" || kind === "search" || kind === "profile";
    if (kind === "article") {
      return {
        items: candidates.filter(
          (item) => item.matches(".Post-Main") || Boolean(item.querySelector(".Post-RichText, .Post-Title")),
        ),
        candidates: candidates.length,
        allowFallback: false,
      };
    }
    return {
      items: candidates.filter((item) => !isBlockedPage(item)),
      candidates: candidates.length,
      allowFallback: allowed,
    };
  }

  const items = outermost(Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)));
  if (items.length === 0) return { items: [], candidates: 0, allowFallback: true };
  const container = root instanceof Document ? root.body : (root as HTMLElement);
  const pageText = normalizeWhitespace(container?.textContent ?? "");
  // If the page itself is the 403 JSON error and none of the candidates has
  // real post content, report "no feed" rather than capturing the error text.
  if (BLOCKED_TEXT.test(pageText) && !items.some((item) => item.querySelector("h2, .RichText"))) {
    return { items: [], candidates: items.length, allowFallback: false };
  }
  return {
    items: items.filter((item) => !isBlockedPage(item)),
    candidates: items.length,
    allowFallback: true,
  };
}

/**
 * Semantic cards win. Only feed/search/profile/question list surfaces may use
 * permalink fallback when that primary selection is empty; answer
 * permalinks, articles, pins, zvideos and the hot list are detail/explore
 * contracts whose sidebars must never become items.
 */
export function discoverZhihuItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  const doc = root instanceof Document ? root : (root.ownerDocument ?? document);
  const href = doc.defaultView?.location?.href ?? location.href;
  const page = pageOf(href);
  const structured = findStructuredZhihuItems(root, page);
  const collectFallback = () =>
    structured.allowFallback
      ? findCardsByPermalinks(root, "zhihu", {
          minHeight: 0,
          minText: 20,
          useTextContent: true,
          accept: zhihuFallbackAcceptor(page),
        })
      : [];
  if (structured.items.length > 0) {
    return auditStructuredDiscovery(structuredItemDiscovery(structured.items), collectFallback, {
      coverage: options.coverage,
    });
  }
  if (!structured.allowFallback) return structuredItemDiscovery([]);

  const fallbackItems = collectFallback();
  return discoverWithFallback(
    () => [],
    () => fallbackItems,
    { candidates: () => structured.candidates, coverage: options.coverage },
  );
}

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

function extractZhihuDom(element: HTMLElement): PostDraft | null {
  if (isBlockedPage(element)) return null;
  const href = currentHref(element);
  const page = pageOf(href);
  if (page.kind === "answer-detail" && page.answerId) {
    // On an answer detail page only the answer named by the URL is the post;
    // sibling answer cards must never fall through to feed extraction.
    return extractAnswerPermalink(element, page.answerId);
  }
  if (page.kind === "question" && element.matches(".AnswerItem")) {
    return extractQuestionAnswer(element);
  }
  if (page.kind === "article") return extractArticlePage(element);
  if (page.kind === "pin") return extractPin(element);
  if (page.kind === "zvideo") return extractZvideoPage(element);
  if (page.kind === "search") return extractSearchResult(element);
  if (page.kind === "hot") return extractHotListItem(element);
  if (page.kind === "profile") return extractProfileCard(element);
  return extractHomeCard(element);
}

export const zhihuAdapter: PlatformAdapter = {
  platform: "zhihu",
  hosts: ["zhihu.com"],

  findItems(root) {
    return discoverZhihuItems(root).items;
  },

  discoverItems(root, options) {
    return discoverZhihuItems(root, options);
  },

  isItem(element) {
    const page = pageOf(currentHref(element));
    if (page.kind === "answer-detail") {
      return element.matches(".AnswerItem") && answerIdOf(element) === page.answerId;
    }
    if (page.kind === "article") {
      return (
        element.matches("article") &&
        (element.matches(".Post-Main") || Boolean(element.querySelector(".Post-RichText, .Post-Title")))
      );
    }
    if (page.kind !== "feed") {
      return element.matches(PAGE_ITEM_SELECTOR[page.kind as ZhihuListKind]);
    }
    return element.matches(ITEM_SELECTOR);
  },

  extract(element): PostDraft | null {
    const draft = extractZhihuDom(element);
    return draft ? applyZhihuInitialState(element, draft) : null;
  },

  surface(url) {
    return surfaceOf(url.href);
  },

  describe() {
    return "Zhihu feed, question, article, pin, zvideo, search, profile and hot list";
  },
};
