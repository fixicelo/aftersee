import { DEFAULT_STAT_RULES, parseCompactCount } from "../../adapter";
import { parsePermalink } from "../../../canonical";
import { normalizeWhitespace } from "../../../text";
import type { PostStats } from "../../../types";
import { isHiddenCount } from "./shared";

const COUNT_TOKEN = "\\d[\\d,]*(?:\\.\\d+)?\\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?";
const COUNT_ONLY = new RegExp(`^${COUNT_TOKEN}$`);
const COUNT_ANY = new RegExp(COUNT_TOKEN);
function buttonLabelText(button: HTMLElement): string {
  const parts: string[] = [];
  for (const title of Array.from(button.querySelectorAll("svg title"))) {
    const value = normalizeWhitespace(title.textContent ?? "");
    if (value) parts.push(value);
  }
  for (const node of [button, ...Array.from(button.querySelectorAll<HTMLElement>("[aria-label], [title]"))]) {
    const value = node.getAttribute("aria-label") ?? node.getAttribute("title") ?? "";
    if (value) parts.push(normalizeWhitespace(value));
  }
  return parts.join(" ");
}
/** Visible numeric leaves only. Width-animated counters can carry the old
 * value as a hidden leaf next to the new one; reading `textContent` of the
 * button concatenates them ("<a>" + "<b>" -> <a><b>). */
function visibleCountValues(button: HTMLElement): string[] {
  const values: string[] = [];
  for (const node of Array.from(button.querySelectorAll<HTMLElement>("span, div"))) {
    if (node.children.length > 0) continue;
    if (node.closest("svg")) continue;
    if (isHiddenCount(node, button)) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (COUNT_ONLY.test(text)) values.push(text);
  }
  return values;
}

/**
 * Threads renders its action bar in a fixed order (Like, Reply, Repost,
 * Share, Save). When no accessible label matches DEFAULT_STAT_RULES at all —
 * a locale the shared vocabulary does not cover — fall back to that order.
 * The trailing Save count has no `PostStats` field, so only the first four
 * positions are mapped; the row must be complete so other buttons cannot
 * masquerade as stats.
 */
const THREADS_ACTION_FALLBACK: Array<"reactions" | "comments" | "reposts" | "shares"> = [
  "reactions",
  "comments",
  "reposts",
  "shares",
];

function threadsStats(element: HTMLElement): PostStats | undefined {
  const stats: PostStats = {};
  const buttons = Array.from(element.querySelectorAll<HTMLElement>('button, [role="button"]'));
  let ruleMatched = false;
  for (const button of buttons) {
    const label = buttonLabelText(button);
    if (!label) continue;
    const rule = DEFAULT_STAT_RULES.find((item) => !(item.field in stats) && item.label.test(label));
    if (!rule) continue;
    ruleMatched = true;
    const leaves = visibleCountValues(button);
    const raw = leaves.length > 0 ? leaves[leaves.length - 1] : label.match(COUNT_ANY)?.[0];
    if (!raw) continue;
    const value = parseCompactCount(raw);
    if (value !== undefined) stats[rule.field] = value;
  }
  if (!ruleMatched) {
    const counted = buttons
      .filter((button) => button.querySelector("svg"))
      .map((button) => visibleCountValues(button))
      .filter((leaves) => leaves.length > 0)
      .map((leaves) => leaves[leaves.length - 1]!);
    if (counted.length >= THREADS_ACTION_FALLBACK.length) {
      for (const [index, field] of THREADS_ACTION_FALLBACK.entries()) {
        const value = parseCompactCount(counted[index]!);
        if (value !== undefined) stats[field] = value;
      }
    }
  }
  return Object.keys(stats).length > 0 ? stats : undefined;
}

/**
 * The permalink header sits outside the post card. On the live page it is a
 * semantic heading linked to the post being viewed, followed by a sibling text
 * block that starts with the view count:
 *
 *   <div>
 *     <div><a href="/@handle/post/code"><h1>…</h1></a></div>
 *     <div><span>23.2K views</span></div>
 *   </div>
 *
 * Read the count-leading sibling of that linked heading, so neither the
 * heading wording nor the views label can hide the number in another locale.
 * The heading's href must resolve to the same post code as the page URL;
 * a number beside an unrelated heading is not views.
 */
const VIEWS_HEADING_VALUE = new RegExp(`^(${COUNT_TOKEN})(?:\\s|$)`);
const VIEWS_HEADING_MAX_TEXT = 80;
const VIEWS_HEADING_MAX_VALUE = 24;

function headerViewsBeside(heading: HTMLElement): number | undefined {
  let node: HTMLElement = heading;
  for (let depth = 0; depth < 3; depth++) {
    const parent = node.parentElement;
    if (!parent) return undefined;
    if (normalizeWhitespace(parent.textContent ?? "").length > VIEWS_HEADING_MAX_TEXT) return undefined;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === node || sibling.contains(heading)) continue;
      const text = normalizeWhitespace(sibling.textContent ?? "");
      if (!text || text.length > VIEWS_HEADING_MAX_VALUE) continue;
      const match = text.match(VIEWS_HEADING_VALUE);
      if (!match) continue;
      const value = parseCompactCount(match[1]);
      if (value !== undefined) return value;
    }
    node = parent;
  }
  return undefined;
}

function pageViews(doc: Document, postCode: string): number | undefined {
  for (const heading of Array.from(doc.querySelectorAll<HTMLElement>("h1"))) {
    const link = heading.closest("a[href]");
    if (!link) continue;
    const target = parsePermalink((link as HTMLAnchorElement).href, "threads");
    if (!target || target.externalId !== postCode) continue;
    const value = headerViewsBeside(heading);
    if (value !== undefined) return value;
  }
  return undefined;
}

export { COUNT_TOKEN, COUNT_ONLY, COUNT_ANY, buttonLabelText, visibleCountValues, THREADS_ACTION_FALLBACK, threadsStats, pageViews };
