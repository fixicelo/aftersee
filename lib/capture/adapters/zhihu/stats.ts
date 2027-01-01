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
/* Stats                                                                     */
/* ------------------------------------------------------------------------- */

const ZHIHU_STAT_RULES: StatRule[] = [
  // 喜欢 / 感谢 are separate actions, not extra 赞同: a generic "赞|喜歡" rule
  // would let the like count overwrite the upvote total. Only 赞同 is the
  // headline reaction; the others live in `reactionTypes`.
  ...DEFAULT_STAT_RULES.filter((rule) => rule.field !== "reactions"),
  { field: "reactions", label: /(?:赞同|讚同)/ },
  // The comment button reads "108 条评论" ("添加评论" when there are none).
  { field: "comments", label: /条评论/ },
];

const COUNT_TEXT = /^\d[\d,]*(?:\.\d+)?\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?$/;

type ZhihuActionRole = "upvote" | "downvote" | "like" | "collect" | "comment";

/**
 * Structural action markers. Zhihu keeps the same button/icon classes when
 * the interface language changes, so reading them keeps reactions, comments
 * and collects detectable on a translated page without relying on the
 * Chinese labels (`赞同`, `条评论`, `收藏`).
 */
function zhihuActionRole(button: HTMLElement): ZhihuActionRole | null {
  const cls = typeof button.className === "string" ? button.className : "";
  if (/VoteButton--down|TriangleDown/.test(cls)) return "downvote";
  if (/VoteButton--up|TriangleUp/.test(cls) || /(?:^|\s)VoteButton(?:\s|$)/.test(cls)) return "upvote";
  const icons = Array.from(button.querySelectorAll("svg, use, i, img"))
    .map((node) =>
      [
        node.getAttribute("class"),
        node.getAttribute("href"),
        node.getAttribute("xlink:href"),
        node.getAttribute("src"),
      ]
        .filter(Boolean)
        .join(" "),
    )
    .join(" ");
  if (/\b(?:Zi|ZDI)--Heart\b/i.test(icons)) return "like";
  if (/\b(?:Zi|ZDI)--Star\b/i.test(icons)) return "collect";
  if (/\bZDI--ChatBubble|\bZi--Comments?\b|\bCommentFill|\bChatBubble\b/i.test(icons)) {
    return "comment";
  }
  return null;
}

/** One number inside an action button ("Upvote 1.2K" / "579 comments"). */
function actionCountOf(button: HTMLElement): number | undefined {
  for (const raw of [button.getAttribute("aria-label") ?? "", button.textContent ?? ""]) {
    const numbers = Array.from(
      normalizeWhitespace(raw).matchAll(/\d[\d,]*(?:\.\d+)?\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?\+?/g),
    ).map((match) => match[0]);
    if (numbers.length !== 1) continue;
    const value = parseCompactCount(numbers[0]!);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The action's own name with the trailing count removed (for non-Chinese locales). */
function actionLabelOf(button: HTMLElement, aria: string): string {
  const raw = normalizeWhitespace(aria || button.textContent || "");
  const stripped = raw
    .replace(/\s*\d[\d,]*(?:\.\d+)?\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?\+?\s*$/, "")
    .trim();
  return stripped.length > 0 && stripped.length <= 24 ? stripped : "";
}

/** The collect button's only text is its count ("收藏" when the count is zero). */
function collectsFrom(scope: HTMLElement): number | undefined {
  const buttons = Array.from(
    scope.querySelectorAll<HTMLElement>('button, [role="button"]'),
  );
  for (const button of buttons) {
    const aria = normalizeWhitespace(button.getAttribute("aria-label") ?? "");
    const role = zhihuActionRole(button);
    if (role !== "collect" && !aria.includes("收藏")) continue;
    if (role === "collect") {
      const fromStructure = actionCountOf(button);
      if (fromStructure !== undefined) return fromStructure;
    }
    const text = normalizeWhitespace(button.textContent ?? "").replace(/^收藏\s*/, "");
    if (COUNT_TEXT.test(text)) {
      const value = parseCompactCount(text);
      if (value !== undefined) return value;
    }
    const fromLabel = aria.match(/收藏\s*([\d][\d,.]*\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?)/);
    if (fromLabel) {
      const value = parseCompactCount(fromLabel[1]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

const ZHIHU_REACTION_LABELS = ["赞同", "喜欢", "感谢"] as const;

/** The count a reaction button renders: its own digits, or bare digits before it. */
function reactionCount(button: HTMLElement, label: string): number | undefined {
  const name = escapeRegExp(label);
  const own = normalizeWhitespace(button.textContent ?? "").replace(new RegExp(`^${name}\\s*`), "");
  if (COUNT_TEXT.test(own)) return parseCompactCount(own);
  const aria = normalizeWhitespace(button.getAttribute("aria-label") ?? "");
  const fromAria = aria.match(
    new RegExp(`${name}\\s*([\\d][\\d,.]*\\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?)`),
  );
  if (fromAria) return parseCompactCount(fromAria[1]);
  // The current feed renders `<span>19</span><button aria-label="喜欢">喜欢</button>`:
  // the count sits outside the button rather than inside it. A sibling button
  // (the 收藏 count) is never this label's count.
  const previous = button.previousElementSibling;
  if (previous && !previous.closest('button, [role="button"]')) {
    const text = normalizeWhitespace(previous.textContent ?? "");
    if (COUNT_TEXT.test(text)) return parseCompactCount(text);
  }
  return undefined;
}

/**
 * 赞同 / 喜欢 / 感谢 are three different actions. Folding them into one
 * `reactions` number loses the distinction and invents a total the page never
 * printed, so keep each label as the page names it. When the feed renders a
 * label without a number ("喜欢" alone) the count is unknown and is skipped.
 */
interface ZhihuReactions {
  entries: ReactionCount[];
  upvote?: number;
}

function reactionTypesFrom(scope: HTMLElement): ZhihuReactions | undefined {
  const out = new Map<string, ReactionCount>();
  let upvote: number | undefined;
  for (const button of Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
    const aria = normalizeWhitespace(button.getAttribute("aria-label") ?? "");
    const role = zhihuActionRole(button);
    const byLabel = ZHIHU_REACTION_LABELS.find((name) => aria.includes(name));
    if (!byLabel && role !== "upvote" && role !== "like") continue;
    const label = byLabel ?? actionLabelOf(button, aria);
    if (!label) continue;
    const count = reactionCount(button, label);
    if (count === undefined) continue;
    const known = out.get(label);
    if (!known) out.set(label, { label, count });
    else if (count > known.count) known.count = count;
    if (role === "upvote" || label === "赞同") upvote = Math.max(upvote ?? 0, count);
  }
  if (out.size === 0) return undefined;
  return {
    entries: [...out.values()].sort((left, right) => right.count - left.count),
    ...(upvote !== undefined ? { upvote } : {}),
  };
}

/**
 * A rounded counter ("4 万", "1.2K") cannot be compared numerically with the
 * structured payload: 4 万 is 40000, but the exact count may be 39876. Only
 * these visible fields may be replaced by a smaller exact structured value.
 */
const MAGNITUDE_COUNT = "\\d[\\d,]*(?:\\.\\d+)?\\s*(?:[KkMmBbWw]|千|萬|万|億|亿)\\+?";
const ZHIHU_REACTION_WORD = /(?:赞同|讚同|喜欢|喜歡|感谢|感謝)/;
const ZHIHU_COMMENT_WORD = /(?:条\s*)?(?:评论|評論|comment(?:s)?)/i;

function roundedCountNear(text: string, label: RegExp): boolean {
  const flags = label.flags.includes("i") ? "i" : "";
  const source = label.source;
  return new RegExp(
    `(?:${MAGNITUDE_COUNT})\\s*(?:${source})|(?:${source})\\s*[:：]?\\s*[^\\d]{0,6}?${MAGNITUDE_COUNT}`,
    flags,
  ).test(text);
}

/** A counter written with a magnitude suffix ("4 万", "1.2K") is not exact. */
function hasMagnitudeCount(text: string): boolean {
  return new RegExp(MAGNITUDE_COUNT).test(text);
}

/** Which visible counters were rendered in rounded magnitude notation. */
function roundedVisibleCounts(scope: HTMLElement): { reactions?: boolean; comments?: boolean } {
  let reactions = false;
  let comments = false;
  for (const button of Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
    const aria = normalizeWhitespace(button.getAttribute("aria-label") ?? "");
    const label = normalizeWhitespace(button.textContent ?? "");
    const role = zhihuActionRole(button);
    const previous = button.previousElementSibling;
    const previousText =
      previous && !previous.closest('button, [role="button"]')
        ? normalizeWhitespace(previous.textContent ?? "")
        : "";
    const context = `${aria} ${label} ${previousText}`.trim();
    const reactionish =
      role === "upvote" ||
      role === "like" ||
      ZHIHU_REACTION_LABELS.some((name) => context.includes(name));
    // The VoteButton and ChatBubble classes survive a translated interface.
    // For those buttons the magnitude suffix in their own count is enough to
    // tell the exact structured payload may be smaller than the rounded text.
    // Buttons without the structural marker keep the label-based fallback.
    const ownCount = `${aria} ${label}`;
    if (
      (role === "upvote" && hasMagnitudeCount(ownCount)) ||
      (reactionish && roundedCountNear(context, ZHIHU_REACTION_WORD))
    ) {
      reactions = true;
    }
    if (
      (role === "comment" && hasMagnitudeCount(ownCount)) ||
      ((role === "comment" || ZHIHU_COMMENT_WORD.test(context)) &&
        roundedCountNear(context, ZHIHU_COMMENT_WORD))
    ) {
      comments = true;
    }
  }
  // Some locales render the counter as plain text next to the label instead
  // of inside a button.
  for (const node of Array.from(scope.querySelectorAll<HTMLElement>("a, span, div"))) {
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!text || text.length > 48) continue;
    if (roundedCountNear(text, ZHIHU_REACTION_WORD)) reactions = true;
    if (roundedCountNear(text, ZHIHU_COMMENT_WORD)) comments = true;
  }
  return {
    ...(reactions ? { reactions: true } : {}),
    ...(comments ? { comments: true } : {}),
  };
}

function statsOf(element: HTMLElement): PostStats | undefined {
  const scope = element.querySelector<HTMLElement>(".ContentItem-actions") ?? element;
  const stats: PostStats = statsFromVisible(scope, { rules: ZHIHU_STAT_RULES }) ?? {};
  const types = reactionTypesFrom(scope);
  if (types) stats.reactionTypes = types.entries;
  if (stats.collects === undefined) {
    const collects = collectsFrom(scope);
    if (collects !== undefined) stats.collects = collects;
  }
  if (stats.comments === undefined) {
    const commentButton = Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]')).find(
      (button) => zhihuActionRole(button) === "comment",
    );
    const fromButton = commentButton ? actionCountOf(commentButton) : undefined;
    if (fromButton !== undefined) stats.comments = fromButton;
  }
  if (stats.comments === undefined) {
    const meta = element.querySelector<HTMLMetaElement>('meta[itemprop="commentCount"]');
    const value = parseCompactCount(meta?.getAttribute("content") ?? "");
    if (value !== undefined) stats.comments = value;
  }
  if (stats.reactions === undefined) {
    const fromButton =
      types?.upvote ?? types?.entries.find((entry) => entry.label === "赞同")?.count;
    const meta = fromButton === undefined
      ? element.querySelector<HTMLMetaElement>('meta[itemprop="upvoteCount"]')
      : null;
    const value = fromButton ?? parseCompactCount(meta?.getAttribute("content") ?? "");
    if (value !== undefined) stats.reactions = value;
  }
  const cleaned = dropZeroStats(stats);
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/**
 * A rendered zero state ("赞同 0", meta upvoteCount 0) is not a real count:
 * A missing count stays undefined, never 0. The current DOM
 * exposes `aria-label="赞同 0 "` on cards whose visible button has no number,
 * so drop zero values instead of persisting them.
 */
function dropZeroStats(stats: PostStats): PostStats {
  for (const field of [
    "reactions",
    "comments",
    "shares",
    "reposts",
    "views",
    "collects",
    "quotes",
  ] as const) {
    if (stats[field] === 0) delete stats[field];
  }
  if (stats.reactionTypes) {
    const kept = stats.reactionTypes.filter((entry) => entry.count > 0);
    if (kept.length > 0) stats.reactionTypes = kept;
    else delete stats.reactionTypes;
  }
  return stats;
}


export { ZHIHU_STAT_RULES, COUNT_TEXT, zhihuActionRole, actionCountOf, actionLabelOf, collectsFrom, ZHIHU_REACTION_LABELS, reactionCount, reactionTypesFrom, statsOf, dropZeroStats, roundedVisibleCounts };
export type { ZhihuActionRole, ZhihuReactions };
