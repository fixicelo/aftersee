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
/* Time                                                                      */
/* ------------------------------------------------------------------------- */

function localDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): number | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return undefined;
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return undefined;
  }
  return date.getTime();
}

/**
 * Parse an absolute (or calendar-day) label Zhihu shows, e.g.
 * `发布于<ISO timestamp>`, `编辑于<ISO timestamp>`, `昨天 <time>`, `<M月D日>`.
 * Bare relative labels ("<N> 分钟前", "昨天") return null: they are kept as the
 * visible label but should not become an inaccurate postedAt.
 */
function parseZhihuVisibleDate(raw: string | null, now = new Date()): number | null {
  if (!raw) return null;
  const text = normalizeWhitespace(raw);
  const full = text.match(
    /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/,
  );
  if (full) {
    return (
      localDate(
        Number(full[1]),
        Number(full[2]),
        Number(full[3]),
        full[4] ? Number(full[4]) : 0,
        full[5] ? Number(full[5]) : 0,
      ) ?? null
    );
  }
  const dayWord = text.match(/(今天|昨天|前天)\s*(\d{1,2}):(\d{2})/);
  if (dayWord) {
    const offset = dayWord[1] === "前天" ? 2 : dayWord[1] === "昨天" ? 1 : 0;
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - offset,
      Number(dayWord[2]),
      Number(dayWord[3]),
      0,
      0,
    ).getTime();
  }
  const short = text.match(/(?:^|[^\d])(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:\s*(\d{1,2}):(\d{2}))?/);
  if (short) {
    const month = Number(short[1]);
    const day = Number(short[2]);
    const hour = short[3] ? Number(short[3]) : 0;
    const minute = short[4] ? Number(short[4]) : 0;
    let stamp = localDate(now.getFullYear(), month, day, hour, minute);
    // A December card seen in January shows last year's date without the year.
    if (stamp !== undefined && stamp > now.getTime() + 24 * 60 * 60_000) {
      stamp = localDate(now.getFullYear() - 1, month, day, hour, minute);
    }
    return stamp ?? null;
  }
  return null;
}

function createdMetaOf(element: HTMLElement): number | null {
  // Answers carry dateCreated; a Zhuanlan article only exposes datePublished.
  for (const property of ["dateCreated", "datePublished"]) {
    const meta = element.querySelector<HTMLMetaElement>(`meta[itemprop="${property}"]`);
    const parsed = Date.parse(meta?.getAttribute("content") ?? "");
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

/**
 * A changed `dateModified` is the locale-neutral edit signal: no reading of
 * "编辑于" / "Edited" is needed when the structured metadata disagrees with
 * the creation time.
 */
function editedFromMeta(element: HTMLElement): boolean {
  const modified = Date.parse(
    element.querySelector<HTMLMetaElement>('meta[itemprop="dateModified"]')?.getAttribute("content") ?? "",
  );
  const created = createdMetaOf(element);
  return created !== null && !Number.isNaN(modified) && modified !== created;
}

interface ZhihuPosted {
  label: string | null;
  at: number | null;
}

/**
 * Read the time only from a dedicated time node. Scanning the card's innerText
 * used to pick dates out of the question title or answer body
 * (e.g. "some narrative prose…", "如何评价<YYYY年M月D日>…").
 */
function postedOf(element: HTMLElement): ZhihuPosted {
  const timeNode = element.querySelector<HTMLElement>(".ContentItem-time, .SearchItem-time");
  let label = "";
  if (timeNode) {
    const anchor = timeNode.querySelector<HTMLElement>("a");
    label = normalizeWhitespace(anchor?.textContent || timeNode.textContent || "");
  }
  const explicit = element.querySelector<HTMLTimeElement>("time[datetime]");
  const datetime = explicit?.getAttribute("datetime") ?? "";
  const direct = Date.parse(datetime);
  if (!label && explicit) label = normalizeWhitespace(explicit.textContent || datetime);

  if (!label) {
    if (!Number.isNaN(direct)) return { label: normalizeWhitespace(datetime), at: direct };
    return { label: null, at: createdMetaOf(element) };
  }
  if (!Number.isNaN(direct)) return { label, at: direct };

  // The detail page shows "编辑于…" when an answer was edited, but also exposes
  // the original creation time in meta[itemprop="dateCreated"].
  const created = createdMetaOf(element);
  if (created !== null) return { label, at: created };
  if (/^(?:编辑于|修改于|編輯於)/.test(label)) return { label, at: null };
  return { label, at: parseZhihuVisibleDate(label) };
}

/**
 * Labels whose meaning is anchored to the moment of capture ("3 分钟前",
 * "昨天 09:30") rather than to a date printed on the card. A structured
 * publish_timestamp is exact even when the visible label has been rounded
 * to a calendar day.
 */
const APPROXIMATE_ZHIHU_TIME =
  /(?:刚刚|剛才|刚才|秒前|分钟前|分鐘前|小时前|小時前|天前|周前|週前|星期前|个月前|個月前|年前|\bago\b|\bjust now\b|\btoday\b|\byesterday\b|今天|昨天|前天)/i;

function isApproximateZhihuTimeLabel(label: string | null): boolean {
  if (!label) return false;
  return APPROXIMATE_ZHIHU_TIME.test(normalizeWhitespace(label));
}

/**
 * Prefer a visible exact date, but let the card's structured timestamp fill
 * the gaps left by relative labels and edited-only labels. This also covers a
 * visible "昨天 09:30" that parseZhihuVisibleDate can resolve, because that
 * value still depends on the day of capture.
 */
function publishedAtOf(posted: ZhihuPosted, structuredAt?: number): number | null {
  if (structuredAt !== undefined && (posted.at === null || isApproximateZhihuTimeLabel(posted.label))) {
    return structuredAt;
  }
  return posted.at;
}

export {
  localDate,
  parseZhihuVisibleDate,
  createdMetaOf,
  editedFromMeta,
  postedOf,
  isApproximateZhihuTimeLabel,
  publishedAtOf,
};
export type { ZhihuPosted };
