import { normalizeWhitespace } from "../../../text";
import { itemLinksOf, itemPermalink, storyAnchor } from "./links";
import { ITEM_SELECTOR } from "./shared";

/**
 * Poll option rows are `tr.athing` too (inside the same fatitem table) but
 * they have no titleline — only a story row does. Treating them as stories
 * also split the poll's text across three unrelated drafts.
 */
function isStoryRow(row: HTMLElement): boolean {
  return row.matches(ITEM_SELECTOR) && storyAnchor(row) !== null && itemPermalink(row) !== null;
}

function storyTitle(row: HTMLElement): string {
  const anchor = storyAnchor(row);
  return normalizeWhitespace(anchor?.textContent ?? "");
}

/**
 * HN job posts carry no byline, no score and no comment link: their subtext
 * row holds only the age. The same job post is listed on /jobs, on the front
 * page and on its own /item page, so classify the row by that shape rather
 * than by the current pathname alone. Every regular story has a score and/or
 * author, so this cannot match one.
 */
function looksLikeJobRow(meta: HTMLElement | null): boolean {
  if (!meta) return false;
  if (!meta.querySelector("span.age, a.age")) return false;
  if (meta.querySelector("a.hnuser, a[href^='user?id='], .score")) return false;
  // A job subtext row is only the age: no score, no user link, and no
  // item?id comment/discuss link. Every regular story has one of those.
  return itemLinksOf(meta).length === 0;
}

export { isStoryRow, looksLikeJobRow, storyTitle };
