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
import { AUTHOR_CHROME, EDITED_LABEL, authorFollowersOf, composeText, currentHref, currentZhihuHref, detailAnswerId, langOf } from "./detail";
import { feedBodyOf, feedTitleOf, kindOf, surfaceOf } from "./feed";
import { editedFromMeta, parseZhihuVisibleDate, postedOf, publishedAtOf } from "./time";
import { roundedVisibleCounts, statsOf } from "./stats";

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
  content?: {
    type?: string;
    token?: string;
    /** Present on a pure Question card, e.g. a profile "关注了问题" entry. */
    item_num?: number | string;
    upvote_num?: number | string;
    comment_num?: number | string;
    follower_num?: number | string;
    publish_timestamp?: number | string | null;
  };
}

function parsedCardOf(node: Element): ZhihuCard | null {
  const raw = node.getAttribute("data-za-extra-module");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { card?: ZhihuCard };
    return parsed.card ?? null;
  } catch {
    return null;
  }
}

function cardOf(element: HTMLElement): ZhihuCard | null {
  return parsedCardOf(element);
}

function positivePayloadCount(value: unknown): number | undefined {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : undefined;
}

/**
 * Feed cards sometimes render neither an action bar nor a date node, so the
 * visible path finds no counters or postedAt. The same values still exist in
 * the card's data-za-extra-module payload for every content type, not only
 * pure Question cards. A feed wrapper (`.Feed`) can carry a sparse payload
 * while its nested `.ContentItem` carries the counters for the same token, so
 * read matching descendant payloads as well.
 */
function structuredCardMeta(
  element: HTMLElement,
  card: ZhihuCard | null,
): { reactions?: number; comments?: number; postedAt?: number } {
  const primary = card?.content;
  const candidates = [
    card,
    ...Array.from(element.querySelectorAll<Element>("[data-za-extra-module]")).map(parsedCardOf),
  ];
  let reactions: number | undefined;
  let comments: number | undefined;
  let postedAt: number | undefined;
  for (const candidate of candidates) {
    const content = candidate?.content;
    if (!content) continue;
    // Ignore payloads that belong to another card (e.g. an embedded answer).
    if (primary?.token && content.token && content.token !== primary.token) continue;
    if (!primary?.token && primary?.type && content.type && content.type !== primary.type) continue;
    reactions ??= positivePayloadCount(content.upvote_num);
    comments ??= positivePayloadCount(content.comment_num);
    postedAt ??= positivePayloadCount(content.publish_timestamp);
  }
  return {
    ...(reactions !== undefined ? { reactions } : {}),
    ...(comments !== undefined ? { comments } : {}),
    ...(postedAt !== undefined ? { postedAt } : {}),
  };
}

/**
 * Zhihu's visible action bar rounds large counts (for example "4 万"), while
 * the card's embedded payload keeps the exact number. A live feed snapshot
 * showed 12 structured upvote counts, with the sole visible mismatch being
 * 41,313 rendered as "4 万". Prefer the payload for counters and keep the
 * visible breakdown in sync; leave postedAt untouched because the live
 * payload's publish_timestamp was null while the page supplied a date.
 */
function preferStructuredCounts(
  visible: PostStats | undefined,
  meta: { reactions?: number; comments?: number },
  rounded: { reactions?: boolean; comments?: boolean } = {},
): PostStats | undefined {
  if (meta.reactions === undefined && meta.comments === undefined) return visible;
  const next: PostStats = { ...(visible ?? {}) };
  if (meta.reactions !== undefined) {
    const previous = next.reactions;
    // A rounded visible count ("4 万") is not an upper bound on the exact
    // structured value, so it always loses. A plain visible count is already
    // exact: keep the larger of the two so a stale structured payload cannot
    // lower a live counter.
    if (
      previous === undefined ||
      rounded.reactions === true ||
      previous === meta.reactions ||
      meta.reactions >= previous
    ) {
      next.reactions = meta.reactions;
      if (next.reactionTypes?.length) {
        const byLabel = next.reactionTypes.findIndex((entry) => /赞同|upvote/i.test(entry.label));
        const index = byLabel >= 0 ? byLabel : next.reactionTypes.findIndex((entry) => entry.count === previous);
        if (index >= 0) {
          next.reactionTypes = next.reactionTypes.map((entry, position) =>
            position === index ? { ...entry, count: meta.reactions! } : entry,
          );
        }
      }
    }
  }
  if (meta.comments !== undefined) {
    const previous = next.comments;
    if (
      previous === undefined ||
      rounded.comments === true ||
      previous === meta.comments ||
      meta.comments >= previous
    ) {
      next.comments = meta.comments;
    }
  }
  return next;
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
/* Page-surface extraction (question / article / pin / zvideo / lists)       */
/* ------------------------------------------------------------------------- */

/** Turn the cover image of a video post into a poster ref (and keep real videos). */
function posterizeIfVideo(element: HTMLElement, media: MediaRef[]): MediaRef[] {
  if (!element.querySelector("video")) return media;
  return media.map((item) => (item.kind === "image" ? { ...item, kind: "poster" as const } : item));
}

/**
 * Video length as the page prints it: a leaf `mm:ss` caption inside the
 * player block (a zvideo shows "04:42" next to its cover; a video pin shows
 * "00:28"). Only read it when the element actually has a <video>, so a
 * timestamp in a text post is never mistaken for a duration.
 */
function durationSecOf(element: HTMLElement): number | undefined {
  if (!element.querySelector("video")) return undefined;
  const scope =
    element.querySelector<HTMLElement>(".ZVideo-video") ??
    element.querySelector<HTMLElement>(".RichText") ??
    element;
  for (const node of Array.from(scope.querySelectorAll<HTMLElement>("*"))) {
    if (node.children.length > 0) continue;
    const match = normalizeWhitespace(node.textContent ?? "").match(/^(\d{1,2}):(\d{2})$/);
    if (!match) continue;
    return Number(match[1]) * 60 + Number(match[2]);
  }
  return undefined;
}

/** A question link has no answer id; build a canonical permalink from its id. */
function questionPermalinkOf(element: HTMLElement, fallbackId?: string): Permalink | null {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/question/"]'))) {
    try {
      const url = new URL(anchor.getAttribute("href") ?? "", "https://www.zhihu.com");
      if (!/(?:^|\.)zhihu\.com$/.test(url.hostname)) continue;
      const match = url.pathname.match(/^\/question\/(\d+)\/?$/);
      if (!match) continue;
      return {
        externalId: match[1]!,
        canonicalUrl: `https://www.zhihu.com/question/${match[1]}`,
        observedUrl: url.href,
        kind: "post",
      };
    } catch {
      // try the next anchor
    }
  }
  if (fallbackId && /^\d+$/.test(fallbackId)) {
    const canonical = `https://www.zhihu.com/question/${fallbackId}`;
    return { externalId: fallbackId, canonicalUrl: canonical, observedUrl: canonical, kind: "post" };
  }
  return null;
}

/** A card's `content.token` is the same id its permalink carries. */
function tokenPermalink(type: string, token: string): Permalink | null {
  if (!/^\d+$/.test(token)) return null;
  if (type === "Answer") {
    return {
      externalId: token,
      canonicalUrl: `https://www.zhihu.com/answer/${token}`,
      observedUrl: `https://www.zhihu.com/answer/${token}`,
      kind: "post",
    };
  }
  if (type === "Post" || type === "Article" || type === "ColumnArticle") {
    return {
      externalId: token,
      canonicalUrl: `https://zhuanlan.zhihu.com/p/${token}`,
      observedUrl: `https://zhuanlan.zhihu.com/p/${token}`,
      kind: "article",
    };
  }
  if (type === "Zvideo" || type === "Video") {
    return {
      externalId: token,
      canonicalUrl: `https://www.zhihu.com/zvideo/${token}`,
      observedUrl: `https://www.zhihu.com/zvideo/${token}`,
      kind: "video",
    };
  }
  if (type === "Pin") {
    return {
      externalId: token,
      canonicalUrl: `https://www.zhihu.com/pin/${token}`,
      observedUrl: `https://www.zhihu.com/pin/${token}`,
      kind: "post",
    };
  }
  if (type === "Question") {
    return {
      externalId: token,
      canonicalUrl: `https://www.zhihu.com/question/${token}`,
      observedUrl: `https://www.zhihu.com/question/${token}`,
      kind: "post",
    };
  }
  return null;
}

function articleTitleOf(element: HTMLElement): string {
  const node =
    element.querySelector<HTMLElement>(".Post-Title") ?? element.querySelector<HTMLElement>("h1");
  const visible = normalizeWhitespace(node?.textContent ?? "");
  if (visible) return visible;
  return normalizeWhitespace(
    element.querySelector<HTMLMetaElement>('meta[itemprop="headline"]')?.getAttribute("content") ?? "",
  );
}

function articleBodyOf(element: HTMLElement): string {
  // Zhihu hashes/renames CSS classes from time to time; the semantic
  // <article> and an explicit articleBody marker survive that. Only fall
  // back after the named rich-text containers come back empty.
  const rich =
    element.querySelector<HTMLElement>(".Post-RichText") ?? element.querySelector<HTMLElement>(".RichText");
  const richText = normalizeWhitespace(rich?.innerText ?? "");
  if (richText) return richText;

  const semantic = element.querySelector<HTMLElement>('[itemprop="articleBody"]');
  if (semantic) {
    const text = normalizeWhitespace(semantic.innerText);
    if (text) return text;
  }

  const clone = element.cloneNode(true) as HTMLElement;
  for (const node of Array.from(
    clone.querySelectorAll(
      'script, style, noscript, template, header, footer, aside, nav, form, button, [role="button"], [role="navigation"], .ContentItem-actions, .Post-Author, .Post-Header, .AuthorInfo, .ContentItem-time',
    ),
  )) {
    node.remove();
  }
  return normalizeWhitespace(clone.textContent ?? "");
}

/** Zhuanlan article opened at /p/<id> (or zhuanlan.zhihu.com/p/<id>). */
function extractArticle(element: HTMLElement): PostDraft | null {
  if (isBlockedPage(element)) return null;
  const href = currentHref(element);
  const author: Author = authorOf(element);
  const followers = authorFollowersOf(element, author);
  if (followers) {
    author.followers = followers.followers;
    author.followersLabel = followers.followersLabel;
  } else {
    const fromMeta = parseCompactCount(
      element.querySelector<HTMLMetaElement>('meta[itemprop="zhihu:followerCount"]')?.getAttribute("content") ?? "",
    );
    if (fromMeta !== undefined) author.followers = fromMeta;
  }
  const title = articleTitleOf(element);
  const body = articleBodyOf(element);
  const media = extractMediaScoped(element, {
    limit: 12,
    filterElement: (node) => {
      const chrome = node.closest(`${AUTHOR_CHROME}, .Post-Author, .Post-Header`);
      return !chrome || !element.contains(chrome);
    },
  });
  if (!body && media.length === 0) return null;
  const text = composeText(title, body, author.name, element);
  if (text.length < 12 && media.length === 0) return null;
  const posted = postedOf(element);
  const draft = buildDraft({
    platform: "zhihu",
    element,
    permalink: parsePermalink(currentZhihuHref(element), "zhihu") ?? pickPermalink(element, "zhihu")?.info ?? null,
    author,
    text,
    media,
    context: sourceContext(surfaceOf(href), "知乎", href),
    postedAt: posted.at,
    postedLabel: posted.label,
    stats: statsOf(element),
    lang: langOf(element),
    edited: EDITED_LABEL.test(posted.label ?? "") || editedFromMeta(element) || undefined,
  });
  if (!draft) return null;
  draft.kind = "article";
  return draft;
}

interface ZhihuZvideoMeta {
  label: string | null;
  at: number | null;
  views?: number;
  location?: string;
}

function zvideoMetaOf(element: HTMLElement): ZhihuZvideoMeta {
  const text = normalizeWhitespace(element.querySelector<HTMLElement>(".ZVideo-meta")?.textContent ?? "");
  if (!text) return { label: null, at: null };
  // The date, place and view count are recognised by their numeric shape, not
  // by a leading Chinese word: "Published <YYYY-MM-DD> 09:21 · Region · 135 views".
  const dateText = text.match(/\d{4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}\s+\d{1,2}:\d{2}/)?.[0] ?? "";
  const parts = text.split(/[・·|]/).map((part) => normalizeWhitespace(part)).filter(Boolean);
  const datePart = dateText ? parts.find((part) => part.includes(dateText)) ?? dateText : "";
  const label = normalizeWhitespace(datePart) || text;
  const at = parseZhihuVisibleDate(label);
  let views: number | undefined;
  let viewPart: string | undefined;
  for (const part of parts) {
    if (part === datePart) continue;
    const number = part.match(/\d[\d,]*(?:\.\d+)?\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?/);
    if (!number) continue;
    const parsed = parseCompactCount(number[0]);
    if (parsed === undefined) continue;
    views = parsed;
    viewPart = part;
    break;
  }
  const location = parts.find(
    (part) => part !== datePart && part !== viewPart && part.length <= 20 && !/\d/.test(part),
  );
  return { label, at, views, location };
}

/** A standalone zvideo detail page at /zvideo/<id>. */
function extractZvideo(element: HTMLElement): PostDraft | null {
  if (isBlockedPage(element)) return null;
  const href = currentHref(element);
  const author: Author = authorOf(element);
  const title = normalizeWhitespace(element.querySelector<HTMLElement>(".ZVideo-title")?.textContent ?? "");
  const description = normalizeWhitespace(
    element.querySelector<HTMLElement>(".ZVideo-description")?.textContent ?? "",
  );
  const body = description || normalizeWhitespace(element.querySelector<HTMLElement>(".RichText")?.innerText ?? "");
  const text = composeText(title, body, author.name, element);
  const media = posterizeIfVideo(
    element,
    extractMediaScoped(element, {
      limit: 12,
      filterElement: (node) => {
        const chrome = node.closest(`${AUTHOR_CHROME}, .ZVideo-author, .ZVideo-headline, .ZVideo-meta`);
        return !chrome || !element.contains(chrome);
      },
    }),
  );
  if (!text && media.length === 0) return null;
  if (text.length < 12 && media.length === 0) return null;
  const meta = zvideoMetaOf(element);
  let stats = statsOf(element);
  if (meta.views !== undefined && meta.views > 0) stats = { ...(stats ?? {}), views: meta.views };
  const draft = buildDraft({
    platform: "zhihu",
    element,
    permalink: parsePermalink(currentZhihuHref(element), "zhihu") ?? pickPermalink(element, "zhihu")?.info ?? null,
    author,
    text,
    media,
    context: sourceContext(surfaceOf(href), "知乎", href),
    postedAt: meta.at,
    postedLabel: meta.label,
    stats,
    lang: langOf(element),
    durationSec: durationSecOf(element),
    location: meta.location,
  });
  if (!draft) return null;
  draft.kind = "video";
  return draft;
}

/** Search answer cards render the writer as a bold lead-in (`**Jerome**：…`). */
function searchAuthorFromBody(element: HTMLElement, body: string): string {
  const node = element.querySelector<HTMLElement>(".RichText b, .RichText strong");
  const name = normalizeWhitespace(node?.textContent ?? "");
  if (!name || name.length > 40 || !body.startsWith(name)) return "";
  return /^\s*[：:]/.test(body.slice(name.length)) ? name : "";
}

const SEARCH_CONTENT_TYPES = new Set([
  "Answer",
  "Post",
  "Article",
  "ColumnArticle",
  "Zvideo",
  "Video",
  "Pin",
  "Question",
]);

/** Post media only: author avatars/badges in chrome are never content. */
function cardMedia(element: HTMLElement, limit = 9): MediaRef[] {
  return extractMediaScoped(element, {
    limit,
    filterElement: (node) => {
      const chrome = node.closest(AUTHOR_CHROME);
      return !chrome || !element.contains(chrome);
    },
  });
}

/** One .SearchResult-Card from /search. */
function extractSearchCard(element: HTMLElement): PostDraft | null {
  if (isBlockedPage(element)) return null;
  const card = cardOf(element);
  const type = card?.content?.type ?? "";
  const token = card?.content?.token ?? "";
  if (!SEARCH_CONTENT_TYPES.has(type)) return null;
  const picked = pickPermalink(element, "zhihu");
  const permalink =
    picked && (!token || picked.info.externalId === token) ? picked.info : tokenPermalink(type, token);
  if (!permalink) return null;

  const title = feedTitleOf(element);
  const body = feedBodyOf(element);
  const author: Author = authorOf(element);
  if (author.name === "Unknown") {
    const fromBody = searchAuthorFromBody(element, body);
    if (fromBody) author.name = fromBody;
  }
  const text = composeText(title, body, author.name, element);
  const media = cardMedia(element, 9);
  if (!text && media.length === 0) return null;
  if (text.length < 12 && media.length === 0) return null;

  const posted = postedOf(element);
  const cardMeta = structuredCardMeta(element, card);
  const stats = preferStructuredCounts(
    statsOf(element),
    cardMeta,
    roundedVisibleCounts(element.querySelector<HTMLElement>(".ContentItem-actions") ?? element),
  );
  const draft = buildDraft({
    platform: "zhihu",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext(surfaceOf(currentHref(element)), "知乎", currentHref(element)),
    postedLabel: posted.label,
    postedAt: publishedAtOf(posted, cardMeta.postedAt),
    stats,
    lang: langOf(element),
    edited: EDITED_LABEL.test(posted.label ?? "") || editedFromMeta(element) || undefined,
  });
  if (!draft) return null;
  const kind = kindOf(card);
  if (kind && (permalink.kind !== "article" || kind === "article")) draft.kind = kind;
  return draft;
}

/**
 * The 热榜 card shows popularity as a label ("<count> 万热度") inside
 * .HotItem-metrics next to a Share action. Read the label's own text only:
 * the share button and icon are chrome, not part of the heat string.
 */
function hotHeatOf(element: HTMLElement): string | undefined {
  const metrics = element.querySelector<HTMLElement>(".HotItem-metrics");
  if (!metrics) return undefined;
  const copy = metrics.cloneNode(true) as HTMLElement;
  for (const chrome of copy.querySelectorAll(".HotItem-action, button, svg")) chrome.remove();
  const heat = normalizeWhitespace(copy.textContent ?? "");
  return heat || undefined;
}

/** One .HotItem from the 热榜 list. */
function extractHotItem(element: HTMLElement): PostDraft | null {
  if (isBlockedPage(element)) return null;
  const href = currentHref(element);
  const permalink = questionPermalinkOf(element);
  if (!permalink) return null;
  const title = normalizeWhitespace(
    element.querySelector<HTMLElement>(".HotItem-title")?.textContent ?? "",
  );
  const excerpt = normalizeWhitespace(
    element.querySelector<HTMLElement>(".HotItem-excerpt")?.textContent ?? "",
  );
  const text = composeText(title, excerpt, "Unknown", element);
  const media = cardMedia(element, 3);
  if (!text && media.length === 0) return null;
  if (text.length < 12 && media.length === 0) return null;
  const heat = hotHeatOf(element);
  let stats = statsOf(element);
  if (heat) stats = { ...(stats ?? {}), heat };
  const draft = buildDraft({
    platform: "zhihu",
    element,
    permalink,
    author: { name: "Unknown" },
    text,
    media,
    context: sourceContext(surfaceOf(href), "知乎", href),
    stats,
  });
  if (!draft) return null;
  draft.kind = "post";
  return draft;
}

/** The generic feed/profile card path: .Feed on the home feed, .ContentItem on a profile. */
function extractFeedCard(element: HTMLElement): PostDraft | null {
  if (isBlockedPage(element)) return null;
  const href = currentHref(element);
  const picked = pickPermalink(element, "zhihu");
  const card = cardOf(element);
  let permalink = picked?.info ?? null;
  // A question feed card has a /question/<qid> URL that parsePermalink does
  // not recognise; without this it became a derived id with no url at all.
  if (!permalink && card?.content?.type === "Question") {
    permalink = questionPermalinkOf(element, card.content.token);
  }
  const author = authorOf(element);
  const title = feedTitleOf(element);
  const body = feedBodyOf(element);
  const text = composeText(title, body, author.name, element);
  const media = posterizeIfVideo(element, cardMedia(element, 9));
  if (!permalink && text.length < 12 && media.length === 0) return null;

  const posted = postedOf(element);
  const cardMeta = structuredCardMeta(element, card);
  const stats = preferStructuredCounts(
    statsOf(element),
    cardMeta,
    roundedVisibleCounts(element.querySelector<HTMLElement>(".ContentItem-actions") ?? element),
  );
  const draft = buildDraft({
    platform: "zhihu",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext(surfaceOf(href), "知乎", href),
    postedLabel: posted.label,
    postedAt: publishedAtOf(posted, cardMeta.postedAt),
    stats,
    lang: langOf(element),
    durationSec: durationSecOf(element),
    edited: EDITED_LABEL.test(posted.label ?? "") || editedFromMeta(element) || undefined,
  });
  if (!draft) return null;
  const kind = kindOf(card);
  // A /p/ column URL proves the format even when the feed reposts it as a
  // plain "Post" card; otherwise the card's declared type wins.
  if (kind && (permalink?.kind !== "article" || kind === "article")) draft.kind = kind;
  return draft;
}


export { posterizeIfVideo, durationSecOf, questionPermalinkOf, tokenPermalink, articleTitleOf, articleBodyOf, extractArticle, zvideoMetaOf, extractZvideo, searchAuthorFromBody, SEARCH_CONTENT_TYPES, cardMedia, extractSearchCard, extractHotItem, extractFeedCard };
export type { ZhihuZvideoMeta };
