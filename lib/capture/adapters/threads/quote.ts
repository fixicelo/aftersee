import { makeQuoted, pickAuthor, postedLabelFrom } from "../../adapter";
import { parsePermalink } from "../../../canonical";
import { extractMedia } from "../../../media";
import type { MediaRef, QuotedRef } from "../../../types";
import { AUTHOR_ANCHORS, AUTHOR_OPTIONS, authorVerified, handleFromPermalink, identityLines } from "./author";
import { normalizeVideoThumbKind } from "./media";
import { embeddedQuotedFrom } from "./quote-data";
import { ownLines, rawThreadsText } from "./text";
import { topicsOf } from "./topics";

interface ThreadsQuote {
  /** The quoted DOM card, or null when reconstructed from page data. */
  node: HTMLElement | null;
  ref: QuotedRef;
  media: MediaRef[];
  text: string;
}

/**
 * A quoted post is a link block whose /post/ permalink is not the card's own.
 * Threads does not nest an <article> for it; the timestamp anchor of the outer
 * post comes first, so the first foreign permalink marks the reference.
 */
function quoteNode(element: HTMLElement, ownExternalId?: string): HTMLElement | null {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/post/"], a[href*="/t/"]'))) {
    const info = parsePermalink(anchor.href, "threads");
    if (!info || info.externalId === ownExternalId) continue;
    // The live quote card marks BOTH the timestamp and the body as
    // `role="link"` anchors (each wraps the quoted permalink), so `closest`
    // stops at the anchor itself. Walk up from the anchor's parent to the
    // enclosing quote card: a nested pressable container / blockquote, or the
    // role=link wrapper the older saved DOM uses.
    for (let current = anchor.parentElement; current && current !== element; current = current.parentElement) {
      if (current.matches('[role="link"], [data-pressable-container="true"], blockquote')) return current;
    }
    // A media-only quoted card is one anchor wrapping the whole card.
    return anchor;
  }
  return null;
}
function quotedFrom(element: HTMLElement, ownExternalId?: string): ThreadsQuote | null {
  const node = quoteNode(element, ownExternalId);
  if (!node) return embeddedQuotedFrom(element, ownExternalId);
  const info = Array.from(node.querySelectorAll<HTMLAnchorElement>('a[href*="/post/"], a[href*="/t/"]'))
    .map((anchor) => parsePermalink(anchor.href, "threads"))
    .find((parsed) => parsed !== null && parsed.externalId !== ownExternalId);
  // The quoted card's own permalink anchors wrap the quoted caption text on
  // the live layout; treat exactly those anchors as content when reading it.
  const transparent = Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]")).filter((anchor) => {
    const parsed = parsePermalink(anchor.href, "threads");
    return parsed !== null && parsed.externalId !== ownExternalId && parsed.externalId === info?.externalId;
  });
  const author = pickAuthor(node, "threads", AUTHOR_ANCHORS, AUTHOR_OPTIONS);
  if (authorVerified(node, author)) author.verified = true;
  const text = ownLines(rawThreadsText(node, transparent), "", author.name, [
    ...identityLines(author.handle ?? handleFromPermalink(info?.canonicalUrl)),
    ...(author.name && author.name !== "Unknown" ? [author.name] : []),
  ]);
  const media = normalizeVideoThumbKind(extractMedia(node, 6));
  const posted = postedLabelFrom(node);
  const topics = topicsOf(node);
  return {
    node,
    ref: makeQuoted({
      platform: "threads",
      externalId: info?.externalId,
      url: info?.canonicalUrl,
      author,
      text,
      media,
      postedAt: posted.at,
      postedLabel: posted.label,
      topics,
    }),
    media,
    text,
  };
}

export { quoteNode, quotedFrom };
export type { ThreadsQuote };
