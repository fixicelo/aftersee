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
import { durationSecOf, posterizeIfVideo } from "./surfaces";
import { statsOf } from "./stats";
import { editedFromMeta, postedOf } from "./time";
import { surfaceOf } from "./feed";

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
/* Answer detail pages                                                       */
/* ------------------------------------------------------------------------- */

const AUTHOR_CHROME = ".AuthorInfo, .ContentItem-meta, .ContentItem-time, .ContentItem-actions";

function currentHref(element: Element): string {
  return element.ownerDocument.defaultView?.location?.href ?? location.href;
}

/**
 * Path + query of the current page, resolved against zhihu.com. Parsing the
 * absolute `location.href` breaks in test/embedded documents hosted elsewhere
 * (the router only needs the path), so detail-surface permalinks go through
 * this instead.
 */
function currentPathOf(element: Element): string {
  try {
    const url = new URL(currentHref(element), "https://www.zhihu.com");
    return `${url.pathname}${url.search}`;
  } catch {
    return "/";
  }
}

/** The real current URL when it is a zhihu.com page, otherwise its path. */
function currentZhihuHref(element: Element): string {
  const href = currentHref(element);
  try {
    const url = new URL(href, "https://www.zhihu.com");
    if (/(?:^|\.)zhihu\.com$/i.test(url.hostname)) return url.href;
  } catch {
    // fall back to the path below
  }
  return currentPathOf(element);
}

/**
 * Structural follower counter: the sidebar links to
 * `/people/<handle>/followers`; the number sits in the same `.NumberBoard-item`.
 * Requiring the author's own handle keeps the question header's follower count
 * and another author's card out, whatever language the labels are in.
 */
function followersFromBoard(
  doc: Document,
  handle: string | undefined,
): { followers: number; followersLabel: string } | null {
  const slug = handle?.trim();
  if (!slug) return null;
  const anchors = Array.from(
    doc.querySelectorAll<HTMLAnchorElement>(`a[href*="/people/${slug}/followers"]`),
  );
  for (const anchor of anchors) {
    const board = anchor.closest<HTMLElement>(".NumberBoard-item") ?? anchor;
    const valueNode = board.querySelector<HTMLElement>(".NumberBoard-itemValue, [title]");
    const rawValue = valueNode?.getAttribute("title") ?? valueNode?.textContent ?? "";
    const followers = parseCompactCount(rawValue);
    if (followers === undefined) continue;
    const nameNode = board.querySelector<HTMLElement>(".NumberBoard-itemName");
    const valueText = normalizeWhitespace(valueNode?.textContent ?? rawValue);
    const followersLabel = normalizeWhitespace(`${nameNode?.textContent ?? ""} ${valueText}`).slice(0, 80);
    return { followers, followersLabel };
  }
  return null;
}

function detailAnswerId(href: string): string | null {
  try {
    return new URL(href, "https://www.zhihu.com").pathname.match(DETAIL_ANSWER_PATH)?.[1] ?? null;
  } catch {
    return null;
  }
}

function answerIdOf(element: Element): string | null {
  const name = element.getAttribute("name");
  if (name && /^\d+$/.test(name)) return name;
  const itemId = zopOf(element)?.itemId;
  if (typeof itemId === "string" && /^\d+$/.test(itemId)) return itemId;
  return null;
}

function detailAnswerIn(root: ParentNode, answerId: string): HTMLElement | null {
  const candidates =
    root instanceof HTMLElement && root.matches(".AnswerItem")
      ? [root as HTMLElement]
      : Array.from(root.querySelectorAll<HTMLElement>(".AnswerItem"));
  return candidates.find((item) => answerIdOf(item) === answerId) ?? null;
}

/**
 * The opened answer is the only post on a question detail page; sibling
 * answers under the same question are recommendations, not the page's post.
 */
function detailPermalinkOf(element: HTMLElement, answerId: string): Permalink | null {
  const meta = element.querySelector<HTMLMetaElement>('meta[itemprop="url"]')?.getAttribute("content") ?? "";
  const fromMeta = parsePermalink(meta, "zhihu");
  if (fromMeta?.externalId === answerId) return fromMeta;
  try {
    const url = new URL(currentHref(element), "https://www.zhihu.com");
    const parsed = parsePermalink(`https://www.zhihu.com${url.pathname}`, "zhihu");
    if (parsed?.externalId === answerId) return parsed;
  } catch {
    // fall through
  }
  // On a question page (and in search results) meta[itemprop="url"] points at
  // the question or the author; the answer permalink is the link in the card.
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/answer/"]'))) {
    const candidate = parsePermalink(anchor.getAttribute("href") ?? "", "zhihu");
    if (candidate?.externalId === answerId) return candidate;
  }
  return null;
}

function detailTitleOf(element: HTMLElement): string {
  const zopTitle = normalizeWhitespace(String(zopOf(element)?.title ?? ""));
  if (zopTitle) return zopTitle;
  const doc = element.ownerDocument;
  return normalizeWhitespace(
    doc.querySelector<HTMLElement>(".QuestionHeader-title")?.textContent ??
      doc.querySelector<HTMLElement>("h1")?.textContent ??
      "",
  );
}

function composeText(title: string, body: string, authorName: string, element: HTMLElement): string {
  const bodyClean = stripAuthorPrefix(body, authorName);
  return title && bodyClean && !bodyClean.startsWith(title)
    ? `${title}\n\n${bodyClean}`
    : title || bodyClean || genericText(element, authorName);
}

/** "编辑于 <YYYY-MM-DD> …" means the answer was edited after publishing. */
const EDITED_LABEL = /(?:^|[\s·•|])(?:编辑于|編輯於|已编辑|已編輯|修改于|修改於|更新于|更新於|重新编辑|重新編輯)/;

/** Language the answer/feed text declares: its own `lang`, a tagged child, or an ancestor. */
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

/**
 * The answer detail sidebar renders an "关于作者" card with the author's own
 * counters ("回答 <count> / 文章 <count> / 关注者 <count>"). The question header also
 * shows "关注者 <count> 被浏览 …" — that is the QUESTION's follower count and must
 * never be attached to the answer author. So require a small card that both
 * says "关于作者" and names (or links to) this author.
 */
function authorFollowersOf(
  element: HTMLElement,
  author: { name?: string; handle?: string },
): { followers: number; followersLabel: string } | null {
  const doc = element.ownerDocument;
  const fromBoard = followersFromBoard(doc, author.handle);
  if (fromBoard) return fromBoard;
  let best: HTMLElement | null = null;
  let bestLength = Infinity;
  for (const node of Array.from(
    doc.querySelectorAll<HTMLElement>("div, section, aside, article, [class*='Author'], [class*='author']"),
  )) {
    const raw = node.textContent ?? "";
    if (raw.length > 4000 || !raw.includes("关于作者") || !/关注者|關注者/.test(raw)) continue;
    const text = normalizeWhitespace(raw);
    if (text.length > 400) continue;
    const handle = author.handle?.trim();
    const linkMatch = handle
      ? Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]")).some((anchor) =>
          (anchor.getAttribute("href") ?? "").includes(`/people/${handle}`),
        )
      : false;
    const name = normalizeWhitespace(author.name ?? "");
    const nameMatch = name.length >= 2 && text.includes(name);
    if (!linkMatch && !nameMatch) continue;
    if (text.length < bestLength) {
      best = node;
      bestLength = text.length;
    }
  }
  if (!best) return null;
  const match = /(?:关注者|關注者)\s*[:：]?\s*([\d.,]+\s*(?:万|萬|亿|億|千|k|K|m|M|b|B)?\+?)/.exec(
    normalizeWhitespace(best.textContent ?? ""),
  );
  if (!match) return null;
  const followers = parseCompactCount(match[1]);
  if (followers === undefined) return null;
  return { followers, followersLabel: normalizeWhitespace(match[0]).slice(0, 80) };
}

function extractDetail(
  element: HTMLElement,
  answerId: string,
  permalinkOverride: Permalink | null = null,
): PostDraft | null {
  if (isBlockedPage(element)) return null;
  const author: Author = authorOf(element);
  const followers = authorFollowersOf(element, author);
  if (followers) {
    author.followers = followers.followers;
    author.followersLabel = followers.followersLabel;
  }
  const title = detailTitleOf(element);
  const body = normalizeWhitespace(element.querySelector<HTMLElement>(".RichText")?.innerText ?? "");
  // The author avatar in .AuthorInfo sits above the answer; it is not post media.
  let media = extractMediaScoped(element, {
    limit: 12,
    filterElement: (node) => {
      const chrome = node.closest(AUTHOR_CHROME);
      return !chrome || !element.contains(chrome);
    },
  });
  media = posterizeIfVideo(element, media);
  // An empty answer shell (placeholder, deleted answer, login wall) must not
  // create a post: the permalink alone is not evidence of content.
  if (!body && media.length === 0) return null;
  const text = composeText(title, body, author.name, element);
  if (text.length < 12 && media.length === 0) return null;

  const posted = postedOf(element);
  const href = currentHref(element);
  const draft = buildDraft({
    platform: "zhihu",
    element,
    permalink: permalinkOverride ?? detailPermalinkOf(element, answerId),
    author,
    text,
    media,
    context: sourceContext(surfaceOf(href), "知乎", href),
    postedAt: posted.at,
    postedLabel: posted.label,
    stats: statsOf(element),
    lang: langOf(element),
    durationSec: durationSecOf(element),
    edited: EDITED_LABEL.test(posted.label ?? "") || editedFromMeta(element) || undefined,
  });
  if (!draft) return null;
  draft.kind = "post";
  return draft;
}


export { AUTHOR_CHROME, currentHref, currentPathOf, currentZhihuHref, followersFromBoard, detailAnswerId, answerIdOf, detailAnswerIn, detailPermalinkOf, detailTitleOf, composeText, EDITED_LABEL, langOf, authorFollowersOf, extractDetail };
