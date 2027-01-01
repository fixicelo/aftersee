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
import { actionButtonCounts, postActionStats, withNumericReactionFallback } from "./stats";
import { POST_BODY_SELECTORS } from "./textmedia";
import { HEART_ICON, REPEAT_ICON } from "./time";
import { pickText } from "./pages/common";

type JsonObject = Record<string, unknown>;

function bareCount(text: string): number | undefined {
  const value = normalizeWhitespace(text);
  if (!/^\d[\d,.\s]*[KkMmBb]?$/.test(value)) return undefined;
  return parseCompactCount(value);
}

/**
 * Reader tiles draw their counters as `<svg class="lucide-heart"><count></svg>` /
 * `<svg class="lucide-repeat2"><count></svg>` with no aria label and no `stat`
 * class of their own. Walk from the icon to the nearest container that holds
 * this icon only and read its bare count. Stop at containers shared with
 * another icon (the whole stats row), so an empty repeat counter can never
 * borrow the neighbouring heart count.
 */
function iconCount(element: HTMLElement, icon: RegExp): number | undefined {
  for (const svg of Array.from(element.querySelectorAll<SVGElement>("svg"))) {
    if (!icon.test(svg.getAttribute("class") ?? "")) continue;
    let node: HTMLElement | null = svg.parentElement;
    for (let depth = 0; node && node !== element && depth < 4; depth++, node = node.parentElement) {
      if (node.querySelectorAll("svg").length > 1) break;
      const text = pickText(node);
      if (!text) continue;
      const value = bareCount(text);
      if (value !== undefined) return value;
      break;
    }
  }
  return undefined;
}

function listStats(element: HTMLElement): PostStats | null {
  const stats: PostStats = {
    ...(statsFromVisible(element) ?? {}),
    ...(postActionStats(element) ?? {}),
    ...(actionButtonCounts(element) ?? {}),
  };
  if (stats.reactions == null) {
    const value = iconCount(element, HEART_ICON);
    if (value !== undefined) stats.reactions = value;
  }
  if (stats.reposts == null) {
    const value = iconCount(element, REPEAT_ICON);
    if (value !== undefined) stats.reposts = value;
  }
  return withNumericReactionFallback(element, stats);
}

/**
 * "Edited" on Substack would be a small label in the post header/byline (not a
 * timestamp: dateModified changes for ordinary republishes too). Keep the scan
 * out of the article body and header headings so a post about edits or a title
 * starting with "Edited" never sets the flag.
 */
function editedOf(article: HTMLElement): boolean {
  const header = article.querySelector<HTMLElement>(".post-header, [class*='post-header']") ?? article;
  const bodySelector = POST_BODY_SELECTORS.join(", ");
  const any = /\bedited\b/i;
  const start = /^(?:[·•|/\-—–]\s*)?edited\b/i;
  for (const node of Array.from(
    header.querySelectorAll<HTMLElement>("[aria-label], [title], [data-testid], [class*='edited' i]"),
  )) {
    if (node.closest(bodySelector)) continue;
    const meta = normalizeWhitespace(`${node.getAttribute("aria-label") ?? ""} ${node.getAttribute("title") ?? ""}`);
    if (any.test(meta)) return true;
  }
  for (const node of Array.from(header.querySelectorAll<HTMLElement>("span, time, p"))) {
    if (node.closest(bodySelector)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (text.length > 0 && text.length <= 80 && start.test(text)) return true;
  }
  return false;
}


export { bareCount, iconCount, listStats, editedOf };
