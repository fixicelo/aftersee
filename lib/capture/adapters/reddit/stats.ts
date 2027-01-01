import {
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMedia } from "../../../media";
import { removeSearchParams } from "../../../url";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { ITEM_SELECTOR, attr, countAttr, labelText } from "./shared";

// The shared defaults cover English and CJK action labels. Fill in the other
// Reddit interface languages (de/es/fr/pt/it/nl/pl/tr/ru/ja/ko) so a localized
// card's visible counter still lands in the right field. Attribute counts
// (`score`, `comment-count`, `view-count`) are primary; the action bar's
// `data-action-bar-action` controls and `faceplate-number[number]` values are
// the structural second source; the word labels are only a last resort.
const REDDIT_STAT_WORDS: Partial<Record<StatField, string>> = {
  reactions:
    "upvotes?|votes?|stimmen|votos|voti|stemmen|głosy|oylar|голос(?:а|ов)?|投票|추천|좋아요",
  comments:
    "kommentare|comentarios|commentaires|comentários|commenti|opmerkingen|komentarze|yorumlar|комментарии|コメント|댓글|留言",
  reposts:
    "geteilt|compartidos|partages|compartilhamentos|condivisioni|gedeeld|udostępnienia|paylaşımlar|репосты|리포스트|リポスト",
  shares:
    "teilen|compartir|partager|compartilhar|condividi|delen|udostępnij|paylaş|поделиться|공유|分享",
  views:
    "aufrufe|ansichten|vistas|visualizaciones|vues|affichages|visualizações|visualizzazioni|weergaven|wyświetlenia|görüntülenme|просмотры|閲覧|조회",
};
const REDDIT_STAT_RULES: StatRule[] = DEFAULT_STAT_RULES.map((rule) => {
  const extra = REDDIT_STAT_WORDS[rule.field];
  return {
    field: rule.field,
    label: new RegExp(`(?:${rule.label.source}${extra ? `|${extra}` : ""})`, rule.label.flags),
  };
});

/**
 * Search rows have no `score`/`comment-count` attributes. Their counts are
 * faceplate-number elements whose `number` attribute is the exact value
 * (the visible "2.2K" is only a rounded label).
 */
function searchStats(element: HTMLElement): PostStats | undefined {
  const row = element.querySelector<HTMLElement>("[data-testid='search-counter-row']");
  if (!row) return undefined;
  const stats: PostStats = {};
  // The row renders the vote counter first and the comment counter second
  // (separated by "·" punctuation), whatever language the labels are in.
  // Read that order structurally; fall back to word labels only when the
  // counter row does not have exactly two number elements.
  const numbers = Array.from(
    row.querySelectorAll<HTMLElement>("faceplate-number[number], [data-count]"),
  );
  if (numbers.length === 2) {
    const [voteNode, commentNode] = numbers;
    const reactions = parseCompactCount(attr(voteNode!, "number") || attr(voteNode!, "data-count"));
    const comments = parseCompactCount(
      attr(commentNode!, "number") || attr(commentNode!, "data-count"),
    );
    if (reactions !== undefined && comments !== undefined) {
      return { reactions, comments };
    }
  }
  const read = (label: RegExp): number | undefined => {
    for (const node of Array.from(
      row.querySelectorAll<HTMLElement>("faceplate-number[number], [data-count]"),
    )) {
      const around = labelText(node.parentElement?.textContent ?? node.textContent);
      if (!label.test(around)) continue;
      const value = parseCompactCount(attr(node, "number") || attr(node, "data-count"));
      if (value !== undefined) return value;
    }
    const match = labelText(row.textContent).match(
      new RegExp(`([\\d.,]+\\s*[KkMmBb]?)\\s*(?:${label.source})`, "i"),
    );
    return match ? parseCompactCount(match[1]!.replace(/\s+/g, "")) : undefined;
  };
  const reactions = read(REDDIT_STAT_RULES.find((rule) => rule.field === "reactions")!.label);
  const comments = read(REDDIT_STAT_RULES.find((rule) => rule.field === "comments")!.label);
  if (reactions !== undefined) stats.reactions = reactions;
  if (comments !== undefined) stats.comments = comments;
  return Object.keys(stats).length > 0 ? stats : undefined;
}

/**
 * Reddit's action bar lives inside the `<shreddit-post>`'s open shadow root
 * (some surfaces may render it in the light DOM). The controls carry
 * language-neutral `data-action-bar-action` names and their counts are
 * `faceplate-number[number]` attributes — the exact value, unlike the rounded
 * visible "5.2K". Read those before scanning visible words:
 *   - the comments number is inside `[data-action-bar-action='comments']`;
 *   - the vote number shares the closest ancestor of the upvote control that
 *     contains a number (the vote group also holds the downvote control), so
 *     the comments counter is never candidate for `reactions`.
 * Stop at the action row itself: if the vote group has no number of its own,
 * reading the first number in the row could take the comments count instead.
 */
function actionRowStats(element: HTMLElement): PostStats | undefined {
  const roots: Array<HTMLElement | ShadowRoot> = [];
  if (element.shadowRoot) roots.push(element.shadowRoot);
  roots.push(element);
  for (const root of roots) {
    const row = root.querySelector<HTMLElement>("[data-testid='action-row']");
    if (!row) continue;
    const stats: PostStats = {};
    const numberIn = (scope: HTMLElement): number | undefined => {
      const node = scope.querySelector<HTMLElement>("faceplate-number[number], [data-count]");
      return node
        ? parseCompactCount(attr(node, "number") || attr(node, "data-count"))
        : undefined;
    };
    const commentsAction = row.querySelector<HTMLElement>(
      "[data-action-bar-action='comments']",
    );
    if (commentsAction) {
      const comments = numberIn(commentsAction);
      if (comments !== undefined) stats.comments = comments;
    }
    const voteAction = row.querySelector<HTMLElement>("[data-action-bar-action='upvote']");
    if (voteAction) {
      let scope: HTMLElement | null = voteAction;
      while (scope && scope !== row) {
        const reactions = numberIn(scope);
        if (reactions !== undefined) {
          stats.reactions = reactions;
          break;
        }
        scope = scope.parentElement;
      }
    }
    if (Object.keys(stats).length > 0) return stats;
  }
  return undefined;
}

function statsOf(element: HTMLElement): PostStats | undefined {
  const stats: PostStats = {};
  const score = countAttr(element, "score", "vote-count");
  const comments = countAttr(element, "comment-count", "comments-count");
  const views = countAttr(element, "view-count", "views");
  if (score !== undefined) stats.reactions = score;
  if (comments !== undefined) stats.comments = comments;
  if (views !== undefined) stats.views = views;
  const structural = actionRowStats(element);
  if (structural) {
    for (const [field, value] of Object.entries(structural) as Array<[StatField, number]>) {
      if (stats[field] === undefined) stats[field] = value;
    }
  }
  const visible = statsFromVisible(element, {
    ownerSelector: ITEM_SELECTOR,
    rules: REDDIT_STAT_RULES,
  });
  for (const [field, value] of Object.entries(visible ?? {}) as Array<[StatField, number]>) {
    if (stats[field] === undefined) stats[field] = value;
  }
  return Object.keys(stats).length > 0 ? stats : undefined;
}

export { REDDIT_STAT_WORDS, REDDIT_STAT_RULES, searchStats, statsOf };
