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
import { blockText, cleanMediaUrl, srcsetUrl } from "./textmedia";
import { parseSubstackHref, metaContent, pickText, hasClassPrefix, findByClassPrefix, isElementNode } from "./pages/common";

type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------ *
 * List cards
 * ------------------------------------------------------------------ */

function distinctPostIds(element: HTMLElement, doc: Document): Set<string> {
  const ids = new Set<string>();
  for (const link of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const info = parseSubstackHref(link.getAttribute("href"), doc);
    if (info) ids.add(info.externalId);
    if (ids.size > 1) break;
  }
  return ids;
}

function isStrongCard(element: HTMLElement): boolean {
  if (element.matches("article, li, [role='article'], a[data-post-id]")) return true;
  return hasClassPrefix(element, [
    "post-preview",
    "post-card",
    "post-item",
    "feeditem",
    "feed-item",
    "archive-post",
    "linkrow",
    "reader2-post-container",
    "tile",
    "card",
  ]);
}

/**
 * A note that attaches an article carries two post ids (the note permalink
 * and the attached `/p/<slug>` link). The feed unit's explicit
 * `data-entity-key` (c-<note id>) says the card is the note, not the article.
 */
function roleCardIsSingleEntity(roleCard: HTMLElement, doc: Document): boolean {
  if (distinctPostIds(roleCard, doc).size <= 1) return true;
  const holders = Array.from(roleCard.querySelectorAll<HTMLElement>("[data-entity-key]"));
  if (holders.length !== 1) return false;
  const key = (holders[0]!.getAttribute("data-entity-key") ?? "").trim();
  if (!key.startsWith("c-")) return false;
  return Array.from(roleCard.querySelectorAll<HTMLAnchorElement>("a[href]")).some(
    (link) => parseSubstackHref(link.getAttribute("href"), doc)?.externalId === key,
  );
}

function findListItems(
  root: ParentNode,
  doc: Document,
  options: { semanticOnly?: boolean } = {},
): HTMLElement[] {
  const semanticOnly = options.semanticOnly === true;
  const anchors: HTMLAnchorElement[] = [];
  if (isElementNode(root) && (root as Element).tagName === "A") anchors.push(root as HTMLAnchorElement);
  anchors.push(...Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]")));

  const cards: HTMLElement[] = [];
  const consider = (element: HTMLElement) => {
    if (!cards.includes(element)) cards.push(element);
  };

  for (const anchor of anchors) {
    if (!parseSubstackHref(anchor.getAttribute("href"), doc)) continue;

    // Reader/feed tiles are anchors containing the whole card.
    const tile = anchor.closest<HTMLAnchorElement>("a[data-post-id]");
    if (tile) {
      if (tile === anchor) consider(anchor);
      continue;
    }

    // Archive rows are role=article cards with several links to the same post.
    const roleCard = anchor.closest<HTMLElement>('[role="article"]');
    if (roleCard) {
      if (roleCardIsSingleEntity(roleCard, doc)) consider(roleCard);
      continue;
    }

    // Semantic extraction only trusts recognized card markers (classes,
    // roles, tags). A plain permalink link inside an unmarked div is left for
    // the permalink fallback, which requires card content and
    // rejects chrome/recommendation/comments.
    if (semanticOnly && isStrongCard(anchor)) {
      const textLength = pickText(anchor).length;
      if (textLength >= 20 && textLength <= 8000) consider(anchor);
      continue;
    }

    let element: HTMLElement | null = anchor;
    let best: HTMLElement | null = null;
    for (let depth = 0; element && depth < 16; depth++) {
      if (element === doc.body || element === doc.documentElement) break;
      if (element.matches("main, [role='main'], #main")) break;

      const ids = distinctPostIds(element, doc);
      if (ids.size > 1) break;
      const textLength = pickText(element).length;

      if (element !== anchor && isStrongCard(element)) {
        if (textLength >= 20) best = element;
        break;
      }
      if (!semanticOnly && textLength >= 20 && textLength <= 8000) best = element;
      element = element.parentElement;
    }
    if (best) consider(best);
  }

  return cards.filter((card) => !cards.some((other) => other !== card && other.contains(card)));
}

/**
 * Search-result post cards render a preview card whose title/excerpt blocks
 * carry no semantic class token (only hash-named utility classes). They sit
 * as siblings after the meta row inside the same column. Read them from the
 * structure rather than the (absent) class names.
 */
function previewCardText(element: HTMLElement): { title: string; subtitle: string } | null {
  const content = findByClassPrefix(element, ["previewcardcontent"]);
  if (!content) return null;
  const meta = findByClassPrefix(content, ["meta"]);
  const row = meta?.parentElement;
  const column = row?.parentElement;
  if (!row || !column || row.parentElement !== column) return null;
  const blocks: string[] = [];
  for (let node = row.nextElementSibling; node; node = node.nextElementSibling) {
    if (node.tagName === "BUTTON") continue;
    const text = blockText(node as HTMLElement);
    if (text) blocks.push(text);
  }
  if (blocks.length === 0) return null;
  return { title: blocks[0] ?? "", subtitle: blocks.slice(1).join("\n\n") };
}

function listTextParts(element: HTMLElement): { title: string; subtitle: string } {
  const proseMirror = element.querySelector<HTMLElement>(".FeedProseMirror, .ProseMirror");
  if (proseMirror) {
    // A note's ProseMirror body is the note text. Live innerText carries the
    // paragraph breaks that textContent drops; blockText rebuilds them.
    return { title: "", subtitle: blockText(proseMirror) };
  }
  const preview = previewCardText(element);
  const testIdTitle = element.querySelector<HTMLElement>('[data-testid="post-preview-title"]');
  const readerTitle = element.querySelector<HTMLElement>('[class*="reader2-post-title"]');
  const classTitle = findByClassPrefix(element, ["post-title", "title"]);
  const title =
    pickText(testIdTitle) ||
    pickText(readerTitle) ||
    pickText(classTitle) ||
    pickText(element.querySelector("h1, h2, h3, h4")) ||
    preview?.title ||
    pickText(element.querySelector('a[href*="/p/"]')) ||
    "";

  const readerParagraph = element.querySelector<HTMLElement>('[class*="reader2-paragraph"]');
  const explicitSubtitle =
    findByClassPrefix(element, ["excerpt", "subtitle", "description"]) ??
    findByClassPrefix(element, ["notetext", "note-text"]) ??
    readerParagraph ??
    proseMirror;
  let subtitle = explicitSubtitle ? pickText(explicitSubtitle) : (preview?.subtitle ?? "");
  if (!subtitle || subtitle === title) {
    const anchorTexts = Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/p/"]'))
      .map((anchor) => pickText(anchor))
      .filter((text) => Boolean(text) && text !== title && !title.includes(text) && !text.includes(title));
    subtitle = anchorTexts[0] ?? "";
  }
  return { title, subtitle };
}

function authorFromLink(anchor: HTMLAnchorElement): Author | null {
  const name = pickText(anchor);
  if (!name) return null;
  const author: Author = { name };
  const href = anchor.href || anchor.getAttribute("href") || "";
  if (href) author.url = href;
  const id = authorIdFromHref("substack", href);
  if (id) {
    author.handle = id;
    author.id = id;
  }
  return author;
}

/**
 * Substack renders author avatars as a small `img.avatar-*` beside the
 * byline, but the feed's author metadata (name/link) never references that
 * image. Pick only images that are explicitly an avatar (or sit in an author
 * profile link) so a small inline post image is never promoted to an avatar.
 */
function authorAvatarUrl(element: HTMLElement, doc: Document): string | undefined {
  for (const image of Array.from(element.querySelectorAll<HTMLImageElement>("img"))) {
    const hint = `${image.getAttribute("class") ?? ""} ${image.getAttribute("alt") ?? ""}`;
    const inProfile = image.closest('a[href*="/@"]') !== null;
    // Inbox rows carry the publication's 20px avatar in `.reader2-post-head`
    // without an avatar class, width attribute or profile link.
    const inInboxHead = image.closest('[class*="reader2-post-head"]') !== null;
    if (!/avatar|profile picture|profile photo|headshot/i.test(hint) && !inProfile && !inInboxHead) continue;
    const candidates: Array<string | null> = [
      image.currentSrc || null,
      image.getAttribute("src"),
      image.getAttribute("data-src"),
      image.getAttribute("data-lazy-src"),
      image.getAttribute("data-original"),
      srcsetUrl(image.getAttribute("srcset"), doc),
      srcsetUrl(image.getAttribute("data-srcset"), doc),
    ];
    for (const candidate of candidates) {
      const url = cleanMediaUrl(candidate, doc);
      if (url) return url;
    }
  }
  return undefined;
}

function isMetaNoise(text: string): boolean {
  if (/^\d[\d,.\s]*[KkMm]?$/.test(text)) return true;
  if (/^(?:•|·|-|—)$/.test(text)) return true;
  if (/\bago\b/i.test(text)) return true;
  if (/^\d+\s*(?:hrs?|hours?|mins?|minutes?|days?|weeks?|months?|years?|smhdwy)$/i.test(text)) return true;
  return false;
}

function listAuthorBase(element: HTMLElement, doc: Document): Author {
  const meta = findByClassPrefix(element, ["meta"]);
  if (meta) {
    const metaLink = meta.querySelector<HTMLAnchorElement>('a[href*="/@"]');
    const linked = metaLink ? authorFromLink(metaLink) : null;
    if (linked) return linked;
    for (const child of Array.from(meta.children)) {
      if (child.tagName === "TIME") continue;
      if (hasClassPrefix(child, ["stat", "stats", "divider"])) continue;
      const text = pickText(child);
      if (!text || isMetaNoise(text)) continue;
      return { name: text };
    }
  }
  const byline = findByClassPrefix(element, ["byline"]);
  if (byline) {
    for (const link of Array.from(byline.querySelectorAll<HTMLAnchorElement>('a[href*="/@"]'))) {
      const linked = authorFromLink(link);
      if (linked) return linked;
    }
  }
  const pubNameEl = findByClassPrefix(element, ["pubname", "publication-name", "pub-name"]);
  const pubName = pickText(pubNameEl);
  if (pubName) {
    for (const link of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/@"]'))) {
      const linked = authorFromLink(link);
      if (linked && linked.name === pubName) return linked;
    }
    const author: Author = { name: pubName };
    // The reader head wraps the publication name in two links: the article
    // (empty text) and the publication home (the name). Prefer the one that
    // actually shows the name, not whichever anchor happens to come first.
    const pubAnchors = Array.from(pubNameEl?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []);
    const pubAnchor =
      pubAnchors.find((anchor) => normalizeWhitespace(anchor.textContent ?? "") === pubName) ??
      pubAnchors.find((anchor) => !/\/p\//.test(anchor.getAttribute("href") ?? "")) ??
      null;
    const href = pubAnchor?.href || pubAnchor?.getAttribute("href") || "";
    if (href) author.url = href;
    return author;
  }
  for (const link of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href^="/@"], a[href*="substack.com/@"]'))) {
    const linked = authorFromLink(link);
    if (linked) return linked;
  }
  const site = metaContent(doc, 'meta[property="og:site_name"], meta[name="og:site_name"]');
  if (site) return { name: site };
  const metaAuthor = metaContent(doc, 'meta[name="author"]');
  return { name: metaAuthor || "Substack" };
}

function listAuthor(element: HTMLElement, doc: Document): Author {
  const author = listAuthorBase(element, doc);
  const avatar = authorAvatarUrl(element, doc);
  return avatar ? { ...author, avatar } : author;
}


export {
  distinctPostIds,
  isStrongCard,
  roleCardIsSingleEntity,
  findListItems,
  previewCardText,
  listTextParts,
  authorFromLink,
  authorAvatarUrl,
  isMetaNoise,
  listAuthorBase,
  listAuthor,
};
