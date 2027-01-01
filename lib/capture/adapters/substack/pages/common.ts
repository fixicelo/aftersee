import { parsePermalink, type Permalink } from "../../../../canonical";
import { normalizeWhitespace } from "../../../../text";
import type { Surface } from "../../../../types";
import { isPostDocument } from "../metadata";
import { substackPageType } from "./page-type";

export type JsonObject = Record<string, unknown>;


export function documentOf(root: ParentNode): Document {
  if (root.nodeType === 9) return root as Document;
  return (root as Node).ownerDocument ?? document;
}

export function documentHref(doc: Document): string {
  return doc.defaultView?.location?.href || location.href;
}

export function resolveHref(raw: string | null | undefined, doc: Document): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  try {
    return new URL(value, documentHref(doc)).href;
  } catch {
    return null;
  }
}

export function parseSubstackHref(raw: string | null | undefined, doc: Document): Permalink | null {
  const absolute = resolveHref(raw, doc);
  if (!absolute) return null;
  const parsed = parsePermalink(absolute, "substack");
  if (parsed) return parsed;
  // The Substack reader feed (substack.com/home) also recommends articles from
  // publications on their own custom domains. Those cards carry the same
  // `/p/<slug>` path; without this fallback every card whose host is not a
  // *.substack.com subdomain is silently skipped. Only allow this on reader
  // surfaces of Substack itself: a post page's body links must never be
  // mistaken for capture targets, and arbitrary pages keep their own rules.
  let url: URL;
  try {
    url = new URL(absolute);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const docHref = documentHref(doc);
  let docUrl: URL;
  try {
    docUrl = new URL(docHref);
  } catch {
    return null;
  }
  let readerHost = "";
  try {
    readerHost = docUrl.hostname.toLowerCase();
  } catch {
    return null;
  }
  const slug = url.pathname.match(/^\/p\/([A-Za-z0-9-]+)/);
  if (!slug) return null;
  const isReaderHost = readerHost === "substack.com" || readerHost.endsWith(".substack.com");
  if (isReaderHost) {
    if (surfaceOf(docHref) === "post") return null;
  } else {
    // A publication can also run on its own domain. The permalink there is the
    // same `/p/<slug>` path, but we must only accept the page's own article:
    // links inside the article to other posts (or any other custom-domain
    // link) are not capture targets. Require the same host and path plus
    // Substack's publication markup.
    const path = url.pathname.replace(/\/+$/, "");
    if (url.hostname.toLowerCase() !== readerHost) return null;
    if (path !== docUrl.pathname.replace(/\/+$/, "")) return null;
    if (!/^\/p\/[A-Za-z0-9-]+$/.test(path)) return null;
    if (!isSubstackPublicationDocument(doc)) return null;
  }
  return {
    externalId: slug[1]!,
    canonicalUrl: `${url.origin}/p/${slug[1]}`,
    observedUrl: absolute,
    kind: "article",
  };
}

/**
 * Recognisable Substack publication markup (not just any site using `/p/`).
 * Used only to decide whether a custom-domain page is a Substack article.
 */
export function isSubstackPublicationDocument(doc: Document): boolean {
  return Boolean(
    doc.querySelector(
      'script[src*="substackcdn.com"], link[href*="substackcdn.com"], #preloads-json, .single-post-container, [class*="single-post-container"], .post-ufi, [class*="post-ufi"]',
    ),
  );
}

/**
 * Whether the Substack content script owns this document.
 *
 * The manifest entry for arbitrary hosts' /p/ paths also matches unrelated
 * sites that happen to use a `/p/` path (for example zhihu.com question
 * articles and instagram.com/p/<code>). Injecting a second capture runtime
 * there makes two
 * `capture/selftest` listeners compete for the reply, so only Substack hosts —
 * or a custom domain carrying Substack's own publication markup — may start it.
 */
export function isSubstackContentScriptPage(doc: Document, hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "substack.com" || host.endsWith(".substack.com")) return true;
  return isSubstackPublicationDocument(doc);
}

export function metaContent(doc: Document, selector: string): string {
  const meta = doc.querySelector<HTMLMetaElement>(selector);
  return normalizeWhitespace(meta?.getAttribute("content") ?? "");
}

export function pickText(element: Element | null | undefined): string {
  return normalizeWhitespace(element?.textContent ?? "");
}

export function classTokens(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

export function hasClassPrefix(element: Element, prefixes: string[]): boolean {
  const tokens = classTokens(element).map((token) => token.toLowerCase());
  return tokens.some((token) =>
    prefixes.some((prefix) => {
      const lower = prefix.toLowerCase();
      return token === lower || token.startsWith(`${lower}-`) || token.startsWith(`${lower}_`);
    }),
  );
}

export function findByClassPrefix(root: ParentNode, prefixes: string[]): HTMLElement | null {
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("[class]"))) {
    if (hasClassPrefix(element, prefixes)) return element;
  }
  return null;
}

export function isElementNode(root: ParentNode): boolean {
  return typeof (root as Node).nodeType === "number" && (root as Node).nodeType === 1;
}

export function surfaceOf(href: string): Surface {
  switch (substackPageType(href)) {
    case "search":
      return "search";
    case "home":
      return "home";
    default:
      return "post";
  }
}

export function surfaceForDocument(doc: Document, article: HTMLElement | null): Surface {
  const canonical = resolveHref(doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href"), doc);
  if (canonical) return surfaceOf(canonical);
  if (article && isPostDocument(doc, article)) return "post";
  return surfaceOf(documentHref(doc));
}

export function sourceNameForDocument(): string {
  return normalizeWhitespace(document.title).split("|")[0]?.trim() || "Substack";
}
