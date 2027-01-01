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
import { authorAvatarUrl, authorFromLink } from "./list";
import { articleLd, isPostDocument, ldString } from "./metadata";
import { surfaceOf, documentHref, resolveHref, parseSubstackHref, metaContent, pickText, findByClassPrefix } from "./pages/common";

type JsonObject = Record<string, unknown>;

function postAuthorBase(article: HTMLElement, doc: Document, ld: JsonObject | null = articleLd(doc)): Author {
  const raw = ld?.["author"];
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const entry of entries) {
    if (typeof entry === "string") {
      const name = normalizeWhitespace(entry);
      if (name) return { name };
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as JsonObject;
    const name = typeof record.name === "string" ? normalizeWhitespace(record.name) : "";
    if (!name) continue;
    const author: Author = { name };
    if (typeof record.url === "string" && record.url) {
      author.url = record.url;
      const id = authorIdFromHref("substack", record.url);
      if (id) {
        author.handle = id;
        author.id = id;
      }
    }
    return author;
  }

  const header = article.querySelector<HTMLElement>(".post-header, [class*='post-header']") ?? article;
  for (const link of Array.from(header.querySelectorAll<HTMLAnchorElement>('a[href*="/@"]'))) {
    const linked = authorFromLink(link);
    if (linked) return linked;
  }
  const byline = findByClassPrefix(article, ["byline"]);
  if (byline) {
    for (const link of Array.from(byline.querySelectorAll<HTMLAnchorElement>('a[href*="/@"]'))) {
      const linked = authorFromLink(link);
      if (linked) return linked;
    }
  }
  const metaAuthor = metaContent(doc, 'meta[name="author"]');
  if (metaAuthor && metaAuthor.toLowerCase() !== "substack") return { name: metaAuthor };
  const site = metaContent(doc, 'meta[property="og:site_name"], meta[name="og:site_name"]');
  return { name: site || metaAuthor || "Substack" };
}

function postAuthor(article: HTMLElement, doc: Document, ld: JsonObject | null = articleLd(doc)): Author {
  const author = postAuthorBase(article, doc, ld);
  const avatar = authorAvatarUrl(article, doc);
  return avatar ? { ...author, avatar } : author;
}

function postTextParts(article: HTMLElement, doc: Document, ld: JsonObject | null): { title: string; subtitle: string } {
  const domTitleEl =
    article.querySelector<HTMLElement>(".post-title, [data-testid='post-title']") ??
    findByClassPrefix(article, ["post-title", "title"]);
  const title =
    pickText(domTitleEl) ||
    ldString(ld, "headline") ||
    metaContent(doc, 'meta[property="og:title"], meta[name="og:title"]') ||
    pickText(article.querySelector("h1"));
  const domSubtitle = findByClassPrefix(article, ["subtitle"]);
  const subtitle =
    pickText(domSubtitle) ||
    ldString(ld, "description") ||
    metaContent(doc, 'meta[property="og:description"], meta[name="og:description"]');
  return { title, subtitle };
}

function descriptionAddsInfo(text: string, candidate: string): boolean {
  const value = normalizeWhitespace(candidate);
  if (!value) return false;
  const haystack = normalizeWhitespace(text).toLowerCase();
  const needle = value.toLowerCase();
  if (haystack.includes(needle)) return false;
  // A truncated teaser whose stem is already in the post adds nothing either.
  const stem = needle.replace(/(?:…|\.\.\.)\s*$/, "").trim();
  if (stem.length >= 20 && haystack.includes(stem)) return false;
  return true;
}

/**
 * The subtitle and meta/LD descriptions are usually the same text already
 * included before the body. Only store description when one of them actually
 * carries information the stored text does not.
 */
function extraDescription(
  text: string,
  subtitle: string,
  doc: Document,
  ld: JsonObject | null,
): string | undefined {
  const candidates = [
    subtitle,
    ldString(ld, "description"),
    metaContent(doc, 'meta[name="description"]'),
    metaContent(doc, 'meta[property="og:description"], meta[name="og:description"]'),
  ];
  let best: string | undefined;
  for (const candidate of candidates) {
    const value = normalizeWhitespace(candidate);
    if (!value || !descriptionAddsInfo(text, value)) continue;
    if (!best || value.length > best.length) best = value;
  }
  return best;
}

function validLang(raw: string | null | undefined): string | undefined {
  const tag = normalizeWhitespace(raw ?? "").replace(/_/g, "-");
  return tag.length > 0 && tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag)
    ? tag
    : undefined;
}

function ldLanguage(ld: JsonObject | null): string | undefined {
  const raw = ld?.["inLanguage"];
  if (typeof raw === "string") return validLang(raw);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as JsonObject;
    const name = record.alternateName ?? record.name;
    if (typeof name === "string") return validLang(name);
  }
  return undefined;
}

/**
 * Prefer a language declared on the article/content, then JSON-LD, and only
 * then the document's <html lang>. Note the last one describes the publication
 * UI locale as much as the post (a publication can declare `lang="en"` on a Chinese
 * post), so an explicit per-post declaration wins.
 */
function postLang(article: HTMLElement | null, doc: Document, ld: JsonObject | null): string | undefined {
  if (!article) return undefined;
  const own = validLang(article.getAttribute("lang"));
  if (own) return own;
  for (let node = article.parentElement; node && node !== doc.documentElement; node = node.parentElement) {
    const tag = validLang(node.getAttribute("lang"));
    if (tag) return tag;
  }
  const nested = article.querySelector<HTMLElement>("[lang]");
  if (nested) {
    const tag = validLang(nested.getAttribute("lang"));
    if (tag) return tag;
  }
  const ldTag = ldLanguage(ld);
  if (ldTag) return ldTag;
  return validLang(doc.documentElement?.getAttribute("lang"));
}

function postPermalink(doc: Document, article: HTMLElement, ld: JsonObject | null): Permalink | null {
  const candidates: Array<string | null | undefined> = [
    doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href"),
    metaContent(doc, 'meta[property="og:url"], meta[name="og:url"]'),
    ldString(ld, "url"),
    (() => {
      const page = ld?.["mainEntityOfPage"];
      if (typeof page === "string") return page;
      if (page && typeof page === "object" && !Array.isArray(page)) {
        const id = (page as JsonObject)["@id"] ?? (page as JsonObject).url;
        return typeof id === "string" ? id : null;
      }
      return null;
    })(),
    documentHref(doc),
  ];
  for (const candidate of candidates) {
    const info = parseSubstackHref(candidate, doc);
    if (info) return info;
  }
  // Last resort: a permalink anchor inside the post (never the preferred path
  // on Substack, where body links point at other posts).
  for (const link of Array.from(article.querySelectorAll<HTMLAnchorElement>('a[href*="/p/"]'))) {
    const info = parseSubstackHref(link.getAttribute("href"), doc);
    if (info) return info;
  }
  return null;
}

function noteDetailId(doc: Document): string | null {
  const candidates = [
    doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href"),
    metaContent(doc, 'meta[property="og:url"], meta[name="og:url"]'),
    documentHref(doc),
  ];
  for (const raw of candidates) {
    const absolute = resolveHref(raw ?? null, doc);
    if (!absolute) continue;
    try {
      const path = new URL(absolute).pathname;
      const match = path.match(/\/note\/([A-Za-z0-9-]+)/);
      if (match) return match[1]!;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}


export { postAuthorBase, postAuthor, postTextParts, descriptionAddsInfo, extraDescription, validLang, ldLanguage, postLang, postPermalink, noteDetailId };
export { surfaceForDocument, sourceNameForDocument } from "./pages/common";
