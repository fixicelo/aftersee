import { parseCompactCount } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { PostStats } from "../../../types";
import { DETAIL_SELECTOR, DURATION_LINE, PURE_COUNT, detailInfoOf, innerTextLines } from "./shared";

function countByE2e(element: HTMLElement, names: string[]): number | undefined {
  for (const name of names) {
    const node = element.querySelector<HTMLElement>(`[data-e2e="${name}"]`);
    if (!node) continue;
    const value = parseCompactCount(normalizeWhitespace(node.textContent ?? ""));
    if (value !== undefined) return value;
  }
  return undefined;
}

type DetailCountField = "reactions" | "comments" | "collects" | "shares";

interface DetailCountEntry {
  value: number;
  field?: DetailCountField;
}

const DETAIL_FIELD_PATTERNS: Array<[DetailCountField, RegExp]> = [
  ["reactions", /点赞|點讚|喜欢|喜歡|赞|讚|\blike\b/i],
  ["comments", /评论|評論|留言|\bcomment\b/i],
  ["collects", /收藏|collect|favorite|favourite/i],
  ["shares", /分享|转发|轉發|\bshare\b/i],
];

function detailFieldFor(raw: string | null | undefined): DetailCountField | undefined {
  if (!raw) return undefined;
  for (const [field, pattern] of DETAIL_FIELD_PATTERNS) {
    if (pattern.test(raw)) return field;
  }
  return undefined;
}

/**
 * Detail pages can render bare counters (like, comment, collect, share) in
 * DOM order. Keep every occurrence: equal counts must not collapse and shift
 * the remaining slots. When a counter can be tied to a like/comment/share
 * label or data-e2e name use that identity instead of the slot.
 */
function detailCountEntries(info: HTMLElement): DetailCountEntry[] {
  const nodes: Array<{ node: HTMLElement; value: number }> = [];
  for (const node of Array.from(info.querySelectorAll<HTMLElement>("span, div, p, a, strong, em"))) {
    if (node.children.length > 0) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!PURE_COUNT.test(text)) continue;
    const value = parseCompactCount(text);
    if (value !== undefined) nodes.push({ node, value });
  }
  const allNodes = nodes.map((entry) => entry.node);
  return nodes.map(({ node, value }) => {
    let field: DetailCountField | undefined;
    let scope: HTMLElement | null = node;
    for (let depth = 0; scope && depth < 5; depth += 1) {
      // Only use labels from a scope wrapping one counter: an action bar or
      // a comment section wraps several and must never name them all alike.
      const scopeCounts = allNodes.filter((other) => scope!.contains(other)).length;
      if (scopeCounts === 1) {
        const hints = [
          scope.getAttribute("data-e2e"),
          scope.getAttribute("aria-label"),
          scope.getAttribute("title"),
          typeof scope.className === "string" ? scope.className : "",
        ];
        for (const hint of hints) field = field ?? detailFieldFor(hint);
        if (!field) {
          field = detailFieldFor((scope.textContent ?? "").replace(node.textContent ?? "", " "));
        }
        if (field) break;
      }
      if (scope.matches('[data-e2e="detail-video-info"], [data-e2e="video-detail"]')) break;
      scope = scope.parentElement;
    }
    return { value, field };
  });
}

function detailInfoCounts(info: HTMLElement): number[] {
  return detailCountEntries(info).map((entry) => entry.value);
}

/** Jingxuan cards show "duration \n view-count" (<duration> then <count>). */
function cardViewsOf(element: HTMLElement): number | undefined {
  const lines = innerTextLines(element);
  for (let index = 0; index < lines.length - 1; index += 1) {
    if (!DURATION_LINE.test(lines[index]!)) continue;
    if (!PURE_COUNT.test(lines[index + 1]!)) continue;
    const value = parseCompactCount(lines[index + 1]!);
    if (value !== undefined) return value;
  }
  return undefined;
}

function statsOf(element: HTMLElement): PostStats | undefined {
  let reactions = countByE2e(element, [
    "like-count",
    "feed-like-count",
    "video-like-count",
    "video-player-digg",
  ]);
  let comments = countByE2e(element, ["comment-count", "feed-comment-icon", "video-comment-icon"]);
  let shares = countByE2e(element, ["share-count", "video-player-share"]);
  let views = countByE2e(element, ["view-count", "video-view-count", "play-count"]);

  const info = detailInfoOf(element);
  if (info && (reactions === undefined || comments === undefined || shares === undefined)) {
    const entries = detailCountEntries(info);
    if (entries.some((entry) => entry.field !== undefined)) {
      for (const entry of entries) {
        if (entry.field === "reactions" && reactions === undefined) reactions = entry.value;
        else if (entry.field === "comments" && comments === undefined) comments = entry.value;
        else if (entry.field === "shares" && shares === undefined) shares = entry.value;
      }
    } else if (entries.length >= 4) {
      // The action bar has four counters: like, comment, collect, share. There
      // is no collect field in PostStats, so only use the unambiguous slots.
      const counts = entries.map((entry) => entry.value);
      if (reactions === undefined) reactions = counts[0]!;
      if (comments === undefined) comments = counts[1]!;
      if (shares === undefined) shares = counts[3]!;
    }
  }
  if (views === undefined && !element.matches(DETAIL_SELECTOR) && !element.querySelector(DETAIL_SELECTOR)) {
    views = cardViewsOf(element);
  }

  const stats: PostStats = {};
  if (reactions !== undefined) stats.reactions = reactions;
  if (comments !== undefined) stats.comments = comments;
  if (shares !== undefined) stats.shares = shares;
  if (views !== undefined) stats.views = views;
  return Object.keys(stats).length > 0 ? stats : undefined;
}

export { countByE2e, detailCountEntries, detailInfoCounts, cardViewsOf, statsOf };
