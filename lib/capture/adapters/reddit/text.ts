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
import { ITEM_SELECTOR, attr } from "./shared";

/** Body nodes of this card only; a nested crosspost owns its own text. */
function cardBody(element: HTMLElement): string {
  const body = Array.from(
    element.querySelectorAll<HTMLElement>('div[slot="text-body"], [slot="text-body"] .md, .md'),
  ).find((node) => {
    const owner = node.closest(ITEM_SELECTOR);
    return !owner || owner === element;
  });
  return body?.innerText?.trim() ?? "";
}

function cardTitle(element: HTMLElement): string {
  const fromAttr = attr(element, "post-title");
  if (fromAttr) return fromAttr;
  const heading = Array.from(element.querySelectorAll<HTMLElement>("h1, h2, h3")).find((node) => {
    const owner = node.closest(ITEM_SELECTOR);
    return !owner || owner === element;
  });
  const headingText = heading?.textContent?.trim() ?? "";
  if (headingText) return headingText;
  const titleLink = Array.from(
    element.querySelectorAll<HTMLElement>("[data-testid='post-title-text']"),
  ).find((node) => {
    const owner = node.closest(ITEM_SELECTOR);
    return !owner || owner === element;
  });
  return titleLink?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

/**
 * Reddit renders the post flair as a text chip inside `<shreddit-post-flair>`
 * (empty when the post has no flair). Only this card's own chip counts — a
 * nested crosspost carries its own.
 */
function flairOf(element: HTMLElement): string | undefined {
  const node = Array.from(
    element.querySelectorAll<HTMLElement>("shreddit-post-flair, [slot='post-flair']"),
  ).find((candidate) => {
    const owner = candidate.closest(ITEM_SELECTOR);
    return !owner || owner === element;
  });
  const text = (node?.innerText || node?.textContent || "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 120) : undefined;
}

/** Reddit marks mature/spoiler posts with boolean attributes on the card. */
function flagOf(element: HTMLElement, name: string): boolean {
  if (!element.hasAttribute(name)) return false;
  return !/^(?:false|no|0)$/i.test(attr(element, name));
}

function postText(element: HTMLElement, title: string): string {
  const body = cardBody(element);
  if (title && body && !body.startsWith(title)) return `${title}\n\n${body}`;
  return title || body;
}

export { cardBody, cardTitle, flairOf, flagOf, postText };
