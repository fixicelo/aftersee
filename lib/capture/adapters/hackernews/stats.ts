import type { PostStats } from "../../../types";
import { itemLinksOf } from "./links";

/**
 * HN prints plain integers ("160 points", "211 comments"). Read the leading
 * digits only: a localized label such as "211 Kommentare" must not make the
 * compact-count parser treat its initial "K" as the thousand suffix.
 */
function hnCount(text: string | null | undefined): number | undefined {
  const match = (text ?? "").match(/\d[\d,]*/);
  if (!match) return undefined;
  const value = Number(match[0].replace(/,/g, ""));
  return Number.isFinite(value) ? value : undefined;
}

function statsOf(meta: HTMLElement | null): PostStats | undefined {
  if (!meta) return undefined;
  const stats: PostStats = {};
  // `.score` is HN's machine element for the score; its visible text carries
  // the number ("160 points" on the English site). Parse the digits only.
  const reactions = hnCount(meta.querySelector<HTMLElement>(".score")?.textContent);
  if (reactions !== undefined) stats.reactions = reactions;
  // One non-age item link means the comment action. When it shows a number
  // that is the count; when it shows only "discuss" (no number), the count is 0.
  const links = itemLinksOf(meta);
  const commentLink = links.find((anchor) => hnCount(anchor.textContent) !== undefined);
  if (commentLink) {
    const commentCount = hnCount(commentLink.textContent);
    if (commentCount !== undefined) stats.comments = commentCount;
  } else if (links.length > 0) {
    stats.comments = 0;
  }
  return Object.keys(stats).length > 0 ? stats : undefined;
}

export { hnCount, statsOf };
