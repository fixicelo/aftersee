import {
  authorIdFromHref,
  buildDraft,
  parseCompactCount,
  postedLabelFrom,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { isAvatarMediaUrl } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { bareCount } from "./liststats";
import { interactionCount, schemaTypeNames } from "./metadata";
import { pickText, hasClassPrefix } from "./pages/common";

type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------ *
 * Stats and dates
 * ------------------------------------------------------------------ */

function withNumericReactionFallback(element: HTMLElement, base: PostStats | undefined): PostStats | null {
  const stats: PostStats = base ? { ...base } : {};
  if (stats.reactions == null) {
    const statElements = Array.from(element.querySelectorAll<HTMLElement>("[class]")).filter((node) =>
      hasClassPrefix(node, ["stat", "stats"]),
    );
    for (const stat of statElements) {
      const hasStatChild = Array.from(stat.querySelectorAll<HTMLElement>("[class]")).some((child) =>
        hasClassPrefix(child, ["stat", "stats"]),
      );
      if (hasStatChild) continue;
      const text = pickText(stat);
      if (!/^\d[\d,.\s]*[KkMm]?$/.test(text)) continue;
      const value = parseCompactCount(text);
      if (value !== undefined) {
        stats.reactions = value;
        break;
      }
    }
  }
  const cleaned: PostStats = {};
  if (stats.reactions !== undefined) cleaned.reactions = stats.reactions;
  if (stats.comments !== undefined) cleaned.comments = stats.comments;
  if (stats.shares !== undefined) cleaned.shares = stats.shares;
  if (stats.reposts !== undefined) cleaned.reposts = stats.reposts;
  if (stats.views !== undefined) cleaned.views = stats.views;
  if (stats.collects !== undefined) cleaned.collects = stats.collects;
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

type ActionStatField = "reactions" | "comments" | "reposts" | "shares";

/**
 * Substack's reader inbox uses a `rowUfi-*` action row with the same four
 * controls as the post page: a heart-icon Like button, a Comment button, a
 * restack-icon button and a menu Share button. Unlike Like and Restack, the
 * live Comment button has no descriptive class, icon class or data attribute:
 * its aria-label ("Comment") is the only word-based hint, and that is
 * localized. The row itself still identifies it: once the icon-bearing Like
 * and Restack neighbours are present, the remaining count-bearing, non-menu
 * icon button is the Comment control. Require those neighbours so a numbered
 * button in an unrelated container is never guessed to be a comment counter.
 */
function isReaderRowCommentButton(button: HTMLElement): boolean {
  const row = button.closest<HTMLElement>('[class*="rowUfi" i]');
  if (!row) return false;
  if (button.getAttribute("aria-haspopup") === "menu") return false;
  if (button.querySelector("svg") === null) return false;
  if (bareCount(pickText(button)) === undefined) return false;
  const iconsOf = (node: HTMLElement) =>
    Array.from(node.querySelectorAll("svg"))
      .map((svg) => (svg.getAttribute("class") ?? "").toLowerCase())
      .join(" ");
  const siblings = Array.from(row.querySelectorAll<HTMLElement>("button, [role='button']")).filter(
    (other) => other !== button,
  );
  const hasLike = siblings.some((other) => /heart|lucide-heart/.test(iconsOf(other)));
  const hasRestack = siblings.some((other) => /restack|repost|repeat/.test(iconsOf(other)));
  return hasLike && hasRestack;
}

/**
 * Identify a counter button from its DOM shape before reading any label text.
 * Substack's markup carries language-neutral hints (icon/class names, a menu
 * trigger inside `.post-ufi`), so localized labels only need to be a fallback.
 */
function actionFieldFromShape(button: HTMLElement): ActionStatField | undefined {
  const cls = (button.getAttribute("class") ?? "").toLowerCase();
  const href = (button.getAttribute("data-href") ?? "").toLowerCase();
  const icons = Array.from(button.querySelectorAll("svg"))
    .map((svg) => (svg.getAttribute("class") ?? "").toLowerCase())
    .join(" ");
  if (
    cls.includes("post-ufi-comment-button") ||
    href.includes("/comments") ||
    /lucide-(?:message|comment)/.test(icons)
  ) {
    return "comments";
  }
  if (
    button.closest('[class*="like-button-container"]') ||
    /(?:^|[-_])like-button/.test(cls) ||
    /heart|lucide-heart/.test(icons)
  ) {
    return "reactions";
  }
  if (/restack|repost|repeat/.test(cls) || /restack|repost|repeat|lucide-repeat/.test(icons)) {
    return "reposts";
  }
  if (button.closest(".post-ufi") && button.getAttribute("aria-haspopup") === "menu") {
    return "reposts";
  }
  if (/share/.test(cls) || /share/.test(icons)) return "shares";
  if (isReaderRowCommentButton(button)) return "comments";
  return undefined;
}

function countOnActionButton(button: HTMLElement): number | undefined {
  for (const raw of [
    pickText(button),
    button.getAttribute("aria-label") ?? "",
    button.getAttribute("title") ?? "",
  ]) {
    const text = normalizeWhitespace(raw);
    if (!text) continue;
    const match = text.match(/\d[\d,]*(?:\.\d+)?\s*[KkMmBb]?/);
    if (match) {
      const value = parseCompactCount(match[0]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function postActionStats(article: HTMLElement): PostStats | null {
  const stats: PostStats = {};
  for (const button of Array.from(article.querySelectorAll<HTMLElement>("button, [role='button']"))) {
    const field = actionFieldFromShape(button);
    if (!field || stats[field] !== undefined) continue;
    const value = countOnActionButton(button);
    if (value !== undefined) stats[field] = value;
  }
  const consider = (raw: string) => {
    const text = normalizeWhitespace(raw);
    if (!text || text.length > 80) return;
    const like = text.match(/\blikes?\b[^0-9]{0,8}(\d[\d,.]*\s*[KkMmBb]?)/i);
    if (like && stats.reactions === undefined) {
      const value = parseCompactCount(like[1]);
      if (value !== undefined) stats.reactions = value;
    }
    const comment = text.match(/\bcomments?\b[^0-9]{0,8}(\d[\d,.]*\s*[KkMmBb]?)/i);
    if (comment && stats.comments === undefined) {
      const value = parseCompactCount(comment[1]);
      if (value !== undefined) stats.comments = value;
    }
  };
  for (const element of Array.from(article.querySelectorAll<HTMLElement>("[aria-label], [title]"))) {
    consider(element.getAttribute("aria-label") ?? "");
    consider(element.getAttribute("title") ?? "");
  }
  for (const element of Array.from(article.querySelectorAll<HTMLElement>("button, [role='button']"))) {
    consider(pickText(element));
  }
  // Restacks are Substack's reposts. Their button carries no aria-label; it is
  // the `.post-ufi` menu button whose label is a bare count ("2") or empty
  // when zero. Like/comment buttons have aria-labels and Share says "Share",
  // so a numeric label on a menu button identifies the restack count.
  for (const button of Array.from(
    article.querySelectorAll<HTMLElement>(".post-ufi button[aria-haspopup='menu']"),
  )) {
    const value = parseCompactCount(pickText(button));
    if (value !== undefined && stats.reposts === undefined) {
      stats.reposts = value;
      break;
    }
  }
  return stats.reactions !== undefined || stats.comments !== undefined || stats.reposts !== undefined
    ? stats
    : null;
}

type ArticleInteractionField = "reactions" | "comments" | "reposts";

/**
 * An article's own `interactionStatistic` entries are the language-neutral
 * fallback for the three counts Substack renders in its action row. The
 * ShareAction count is Substack's restack/repost count (it matches the
 * visible restack menu on captured pages).
 */
function articleInteractionField(value: unknown): ArticleInteractionField | undefined {
  for (const name of schemaTypeNames(value)) {
    const action = name
      .replace(/^https?:\/\/schema\.org\//i, "")
      .replace(/^schema:/i, "")
      .trim()
      .toLowerCase();
    if (/^like(?:s|action)?$/.test(action)) return "reactions";
    if (/^comments?(?:action)?$/.test(action)) return "comments";
    if (/^shares?(?:action)?$/.test(action)) return "reposts";
  }
  return undefined;
}

function interactionStatisticStats(ld: Record<string, unknown> | null): PostStats | null {
  const raw = ld?.["interactionStatistic"];
  const counters = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const stats: PostStats = {};
  for (const value of counters) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const field =
      articleInteractionField(record["interactionType"]) ??
      (typeof record.name === "string" ? articleInteractionField(record.name) : undefined);
    if (!field || stats[field] !== undefined) continue;
    const count = interactionCount(record);
    if (count !== undefined) stats[field] = count;
  }
  return Object.keys(stats).length > 0 ? stats : null;
}

/**
 * Substack's own article JSON-LD has exact interaction counts. For each field
 * it supplies, prefer that value over the rendered counter (which can be
 * rounded, localized or even missing); keep any DOM field the JSON-LD lacks.
 * A structured zero is real data, unlike an absent count from an empty DOM
 * restack menu. The caller only passes JSON-LD already matched to the article.
 */
function withJsonLdInteractionStats(
  stats: PostStats | null,
  ld: Record<string, unknown> | null,
): PostStats | null {
  const structured = interactionStatisticStats(ld);
  if (!structured) return stats;
  const merged: PostStats = { ...(stats ?? {}), ...structured };
  return Object.keys(merged).length > 0 ? merged : null;
}

/**
 * Substack's reader inbox draws each counter as a button with an aria-label
 * naming the action and a bare count as its text ("Like" → 234). That label
 * is only a fallback: the icon classes identify Like/Restack and the row
 * shape identifies Comment, so localized wording is not required.
 */
function actionButtonCounts(element: HTMLElement): PostStats | null {
  const stats: PostStats = {};
  const rules: Array<{ pattern: RegExp; field: "reactions" | "comments" | "reposts" | "shares" }> = [
    { pattern: /^(?:like|likes|reaction|reactions)\b/i, field: "reactions" },
    { pattern: /^comments?\b/i, field: "comments" },
    { pattern: /^restacks?\b/i, field: "reposts" },
    { pattern: /^shares?\b/i, field: "shares" },
  ];
  for (const button of Array.from(element.querySelectorAll<HTMLElement>("button, [role='button']"))) {
    const label = normalizeWhitespace(button.getAttribute("aria-label") ?? button.getAttribute("title") ?? "");
    const labelledField =
      label && label.length <= 40 ? rules.find(({ pattern }) => pattern.test(label))?.field : undefined;
    const field = actionFieldFromShape(button) ?? labelledField;
    if (!field || stats[field] !== undefined) continue;
    const value = bareCount(pickText(button));
    if (value !== undefined) stats[field] = value;
  }
  return Object.keys(stats).length > 0 ? stats : null;
}

const INBOX_MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};


export { withNumericReactionFallback, actionFieldFromShape, countOnActionButton, postActionStats, withJsonLdInteractionStats, actionButtonCounts, INBOX_MONTHS };
export type { ActionStatField };
