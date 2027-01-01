import { buildDraft, postedLabelFrom, sourceContext } from "../../../adapter";
import type { Permalink } from "../../../../canonical";
import type { Author, MediaRef, PostDraft, PostStats } from "../../../../types";
import { listAuthor, listTextParts } from "../list";
import { listStats } from "../liststats";
import { articleLd, ldString, postArticle } from "../metadata";
import { substackMedia, substackVideoDuration } from "../textmedia";
import { inboxTimestampPosted, titledDatePosted } from "../time";
import { normalizeWhitespace } from "../../../../text";
import { documentHref, parseSubstackHref, sourceNameForDocument, surfaceForDocument } from "./common";

function languageTag(raw: string | null | undefined): string | undefined {
  const tag = normalizeWhitespace(raw ?? "").replace(/_/g, "-");
  return tag.length > 0 && tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
}

function cardLang(element: HTMLElement, doc: Document): string | undefined {
  const own = languageTag(element.getAttribute("lang"));
  if (own) return own;
  const nested = element.querySelector<HTMLElement>("[lang]");
  const nestedTag = languageTag(nested?.getAttribute("lang"));
  if (nestedTag) return nestedTag;
  for (let node = element.parentElement; node && node !== doc.documentElement; node = node.parentElement) {
    const tag = languageTag(node.getAttribute("lang"));
    if (tag) return tag;
  }
  return languageTag(doc.documentElement?.getAttribute("lang"));
}

/**
 * Shared card extraction for the list-shaped Substack pages: the reader home
 * feed, search results, and both note permalink forms. Each page type has its
 * own extractor that delegates here; post pages never use this path.
 */
export function extractSubstackCard(element: HTMLElement): PostDraft | null {
  const doc = element.ownerDocument ?? document;

  const entityKey = (
    element.getAttribute("data-entity-key") ??
    element.querySelector<HTMLElement>("[data-entity-key]")?.getAttribute("data-entity-key") ??
    ""
  ).trim();
  const noteEntity = entityKey.startsWith("c-");

  let picked: Permalink | null = element.matches("a[href]")
    ? parseSubstackHref(element.getAttribute("href"), doc)
    : null;
  if (!picked && noteEntity) {
    // The note is the entity of this card; an attached article link/preview is
    // secondary and must not replace the note's own permalink.
    for (const link of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/note/"]'))) {
      const info = parseSubstackHref(link.getAttribute("href"), doc);
      if (info && info.kind === "note") {
        picked = info;
        break;
      }
    }
    if (!picked) picked = parseSubstackHref(`https://substack.com/note/${entityKey}`, doc);
  }
  if (!picked) {
    picked = parseSubstackHref(
      element.matches("a[data-post-id]") ? element.getAttribute("href") : element.querySelector<HTMLAnchorElement>('a[href*="/p/"]')?.getAttribute("href"),
      doc,
    );
  }
  if (!picked) {
    const entityUrl =
      element.getAttribute("data-entity-url") ??
      element.querySelector<HTMLElement>("[data-entity-url]")?.getAttribute("data-entity-url");
    picked = parseSubstackHref(entityUrl, doc);
  }
  if (!picked) {
    for (const link of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      const info = parseSubstackHref(link.getAttribute("href"), doc);
      if (info) {
        picked = info;
        break;
      }
    }
  }
  if (!picked) return null;

  const parts = listTextParts(element);
  const title = parts.title;
  const subtitle = parts.subtitle;
  const author: Author = listAuthor(element, doc);
  const text = [title, subtitle].filter(Boolean).join("\n\n");
  const media: MediaRef[] = substackMedia(element, doc);
  const stats: PostStats | null = listStats(element);
  const dateSource = element;

  // Only use an Article record that names this card's own permalink. List
  // pages can carry a featured/recommended article's JSON-LD, and its date or
  // paywall flag must not leak onto every card.
  const ld = articleLd(doc, picked.canonicalUrl);
  const titledDate = titledDatePosted(element);
  const directDate = postedLabelFrom(dateSource);
  const listInboxDate = !directDate.label && directDate.at == null ? inboxTimestampPosted(element) : null;
  const { label, at } = titledDate ?? listInboxDate ?? directDate;
  const ldDate = ldString(ld, "datePublished");
  let postedAt = at;
  if (postedAt == null && ldDate) {
    const parsed = Date.parse(ldDate);
    if (Number.isFinite(parsed)) postedAt = parsed;
  }

  const article = postArticle(doc);
  const surface = surfaceForDocument(doc, article);
  // Schema.org `isAccessibleForFree: false` is Substack's own statement that
  // the article is paywalled; only say so when the page really says it.
  const accessible = ld?.["isAccessibleForFree"];
  const paywalled = accessible === false || accessible === "false" ? true : undefined;
  return buildDraft({
    platform: "substack",
    element,
    permalink: picked,
    author,
    text,
    media,
    context: sourceContext(surface, sourceNameForDocument(), documentHref(doc)),
    postedLabel: label,
    postedAt,
    stats,
    durationSec: substackVideoDuration(element),
    lang: cardLang(element, doc),
    description: undefined,
    edited: false,
    paywalled,
  });
}
