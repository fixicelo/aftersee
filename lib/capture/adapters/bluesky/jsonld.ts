import {
  authorIdFromHref,
  buildDraft,
  excludeMedia,
  genericText,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMediaScoped, isAvatarMediaUrl } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, LinkPreview, MediaRef, PostDraft, QuotedRef, Surface } from "../../../types";

const ITEM_SELECTOR =
  '[data-testid^="feedItem-by-"], [data-testid^="feedItem-"], ' +
  '[data-testid^="postThreadItem-by-"], [data-testid^="postThreadItem-"]';
// Bluesky serves both full avatars and avatars under /img/avatar_thumbnail/. They
// are not included in the shared avatar patterns, so drop them locally by URL.
const AVATAR_MEDIA_URL = /^https?:\/\/cdn\.bsky\.app\/img\/avatar(?:_thumbnail)?\//i;

type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collect every DiscussionForumPosting node, including nested sharedContent. */
function collectDiscussionPostings(value: unknown, out: JsonRecord[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectDiscussionPostings(entry, out);
    return;
  }
  if (!isJsonRecord(value)) return;
  const rawType = value["@type"];
  const types = Array.isArray(rawType) ? rawType : [rawType];
  if (types.includes("DiscussionForumPosting")) out.push(value);
  for (const child of Object.values(value)) collectDiscussionPostings(child, out);
}

/** Every DiscussionForumPosting node on the page, including nested ones. */
function discussionPostings(): JsonRecord[] {
  if (typeof document === "undefined") return [];
  const postings: JsonRecord[] = [];
  for (const script of Array.from(
    document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]'),
  )) {
    try {
      collectDiscussionPostings(JSON.parse(script.textContent ?? ""), postings);
    } catch {
      // Malformed JSON-LD is ignored; the wrapper still gives attribution.
    }
  }
  return postings;
}

/** Outer DiscussionForumPosting nodes whose own permalink is this post. */
function postingsFor(outer: Permalink): JsonRecord[] {
  return discussionPostings().filter((posting) => {
    const nodeUrl = typeof posting.url === "string" ? posting.url : "";
    const nodePermalink = nodeUrl ? parsePermalink(nodeUrl, "bluesky") : null;
    return nodePermalink?.externalId === outer.externalId;
  });
}

/**
 * The anchor-less quote wrapper exposes no permalink in its DOM. Bluesky's
 * server-rendered JSON-LD still carries it: the outer DiscussionForumPosting
 * (post page: mainEntity; profile page: hasPart[]) has `sharedContent` with
 * the quoted post's canonical URL and text. Match the outer post by permalink
 * so one feed with several quoted posts cannot mix up which quote belongs to
 * which. The text is a fallback for when the DOM quote is missing or clamped.
 */
function structuredSharedQuote(
  outer: Permalink,
): { url: string; externalId: string; text?: string } | null {
  for (const posting of postingsFor(outer)) {
    const rawShared = posting.sharedContent;
    const shared = Array.isArray(rawShared) ? rawShared : [rawShared];
    for (const candidate of shared) {
      if (!isJsonRecord(candidate)) continue;
      const sharedUrl = typeof candidate.url === "string" ? candidate.url : "";
      const info = sharedUrl ? parsePermalink(sharedUrl, "bluesky") : null;
      if (info) {
        const text = typeof candidate.text === "string" ? normalizeWhitespace(candidate.text) : "";
        return {
          url: info.canonicalUrl,
          externalId: info.externalId,
          ...(text ? { text } : {}),
        };
      }
    }
  }
  return null;
}

/**
 * Bluesky appends a quote placeholder to the outer post's JSON-LD text. It is
 * never part of the author's words, so strip it before comparing/using it.
 */
const QUOTE_PLACEHOLDER = /\[contains quote post or other embedded content\]/gi;

/**
 * The outer post's JSON-LD text is a fallback for when the visible post text
 * is missing or clamped. Emit nothing for placeholder-only text; the caller
 * keeps the DOM text whenever it is complete.
 */
function structuredPostText(outer: Permalink): string | undefined {
  for (const posting of postingsFor(outer)) {
    const raw = typeof posting.text === "string" ? posting.text : "";
    const text = normalizeWhitespace(raw.replace(QUOTE_PLACEHOLDER, " "));
    if (text) return text;
  }
  return undefined;
}

export {
  isJsonRecord,
  collectDiscussionPostings,
  structuredPostText,
  structuredSharedQuote,
};
export type { JsonRecord };
