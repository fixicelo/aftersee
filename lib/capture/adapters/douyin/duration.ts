import { normalizeWhitespace } from "../../../text";
import { DURATION_LINE, detailInfoOf } from "./shared";

function clockSeconds(raw: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (!match) return undefined;
  const first = Number(match[1]);
  const second = Number(match[2]);
  if (match[3] !== undefined) {
    const third = Number(match[3]);
    if (second > 59 || third > 59) return undefined;
    return first * 3600 + second * 60 + third;
  }
  return first * 60 + second;
}

/**
 * Some jingxuan cards do not nest the time badge under the cover: it sits in a
 * sibling skeleton block (`bxpxnS0I` → `Cp7YkbVA` → `IptnJcJT` → `MVEmDJ0t` →
 * `videoImage`) that still lives in the same card. Climb a few ancestors
 * inside the card for one that names a video/cover area and holds the cover
 * image. Stops before the card root so a page-level container can never turn
 * a stray "12:34" into a duration.
 */
function durationHolder(node: HTMLElement, root: HTMLElement): HTMLElement | null {
  let holder = node.parentElement;
  for (let depth = 0; holder && holder !== root && depth < 5; depth += 1) {
    if (!root.contains(holder)) return null;
    if (
      holder.querySelector("img, video") &&
      /cover|player|video|swiper|slide/i.test(holder.getAttribute("class") ?? "")
    ) {
      return holder;
    }
    holder = holder.parentElement;
  }
  return null;
}

/** Duration shown on the cover badge ("<duration>"), a duration field or the player itself. */
function durationOf(element: HTMLElement): number | undefined {
  const info = detailInfoOf(element) ?? element;
  for (const node of Array.from(
    info.querySelectorAll<HTMLElement>(
      '[data-e2e="video-duration"], [data-e2e="duration"], [class*="duration"], [class*="Duration"]',
    ),
  )) {
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!text || text.length > 40) continue;
    const pair = /^(\d{1,2}:\d{2}(?::\d{2})?)\s*\/\s*(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(text);
    const value = pair ? clockSeconds(pair[2]!) : clockSeconds(text);
    if (value !== undefined && value > 0) return value;
  }
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("span, div, p, em, i"))) {
    if (node.children.length > 0) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!DURATION_LINE.test(text)) continue;
    if (!durationHolder(node, info)) continue;
    const value = clockSeconds(text);
    if (value !== undefined && value > 0) return value;
  }
  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    const seconds = Number(video.duration);
    if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds);
  }
  return undefined;
}

export { clockSeconds, durationHolder, durationOf };
