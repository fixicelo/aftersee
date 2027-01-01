import {
  authorIdFromHref,
  buildDraft,
  mediaFor,
  parseCompactCount,
  pickAuthor,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { isYoutubeLogoPlaceholder } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import type { PlayerResponse } from "./player";
import { stringField } from "./player";
import { EXPAND_HINT } from "./shorts";
import { DESCRIPTION_LIMIT } from "./counts";

function cleanDescriptionText(text: string): string | undefined {
  const value = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return value || undefined;
}

function looksTruncatedDescription(text: string): boolean {
  return EXPAND_HINT.test(text) || /(?:…|\.\.\.)\s*$/.test(text);
}

function playerDescription(player: PlayerResponse | null): string | undefined {
  const short = stringField(player?.videoDetails?.shortDescription);
  if (short) return short.slice(0, DESCRIPTION_LIMIT);
  const raw = player?.microformat?.playerMicroformatRenderer?.description;
  let text: string | undefined;
  if (typeof raw === "string") text = raw;
  else if (raw && typeof raw === "object") text = stringField((raw as { simpleText?: unknown }).simpleText);
  return text ? text.trim().slice(0, DESCRIPTION_LIMIT) : undefined;
}

/**
 * DOM fallbacks are accepted only when they are the whole description: a
 * collapsed snippet ends in "…" / "更多內容" and must not become a teaser.
 */
function descriptionFromDom(element: HTMLElement): string | undefined {
  const doc = element.ownerDocument;
  const snippets = [
    "#description-inline-expander #snippet-text",
    "#description-inline-expander #snippet",
    "#description ytd-text-inline-expander #snippet-text",
    "#description ytd-text-inline-expander #snippet",
  ];
  for (const selector of snippets) {
    const node = element.querySelector<HTMLElement>(selector);
    const text = cleanDescriptionText(node?.textContent ?? "");
    if (text && !looksTruncatedDescription(text)) return text.slice(0, DESCRIPTION_LIMIT);
  }
  const expander = element.querySelector<HTMLElement>("#description-inline-expander");
  if (expander) {
    const text = cleanDescriptionText(expander.textContent ?? "");
    if (text && !looksTruncatedDescription(text)) return text.slice(0, DESCRIPTION_LIMIT);
  }
  for (const selector of ['meta[itemprop="description"]', 'meta[name="description"]', 'meta[property="og:description"]']) {
    const node = doc.querySelector<HTMLMetaElement>(selector);
    const text = cleanDescriptionText(node?.content ?? "");
    if (text && !looksTruncatedDescription(text)) return text.slice(0, DESCRIPTION_LIMIT);
  }
  return undefined;
}


export { cleanDescriptionText, looksTruncatedDescription, playerDescription, descriptionFromDom };
