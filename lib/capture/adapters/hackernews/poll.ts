import { parseCompactCount } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { PollOption } from "../../../types";
import { ITEM_SELECTOR } from "./shared";
import { renderedText } from "./text";

interface HnPollOption {
  text: string;
  points: string | null;
}

/**
 * Poll choices are sibling `tr.athing` rows. Their score is in the following
 * meta row, the same way a story's subtext is.
 */
function pollOptionsOf(row: HTMLElement): HnPollOption[] {
  const scope = row.closest<HTMLElement>("table.fatitem");
  if (!scope) return [];
  const options: HnPollOption[] = [];
  for (const sibling of Array.from(scope.querySelectorAll<HTMLElement>(ITEM_SELECTOR))) {
    if (sibling === row || sibling.querySelector(".titleline")) continue;
    const text = renderedText(sibling.querySelector<HTMLElement>("td.comment") ?? sibling);
    if (!text) continue;
    const meta = sibling.nextElementSibling;
    const points = meta instanceof HTMLElement ? meta.querySelector(".score")?.textContent : null;
    options.push({ text, points: normalizeWhitespace(points ?? "") || null });
  }
  return options;
}

/** Poll choices with their score as a number (`"5 points"` → 5). */
function pollOptionsFor(row: HTMLElement): PollOption[] | undefined {
  const options: PollOption[] = pollOptionsOf(row).map((option) => {
    const out: PollOption = { text: option.text };
    const points = option.points ? parseCompactCount(option.points) : undefined;
    if (points !== undefined) out.points = points;
    return out;
  });
  return options.length > 0 ? options : undefined;
}

export { pollOptionsFor, pollOptionsOf };
export type { HnPollOption };
