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
import { FOLLOWER_NOUNS, escapeRegExp } from "../../../ui-vocab";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { documentOf, documentHref, resolveHref, metaContent } from "./pages/common";

type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------ *
 * JSON-LD and post-page metadata
 * ------------------------------------------------------------------ */

const ARTICLE_LD_TYPES =
  /^(?:Article|NewsArticle|BlogPosting|Report|AnalysisNewsArticle|SocialMediaPosting|LiveBlogPosting|OpinionNewsArticle|ReviewNewsArticle|Posting)$/i;
const SUBSTACK_FOLLOWER_NAME = new RegExp(
  Array.from(new Set(FOLLOWER_NOUNS))
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|"),
  "iu",
);

function isArticleType(value: unknown): boolean {
  const types = Array.isArray(value) ? value : [value];
  return types.some((type) => typeof type === "string" && ARTICLE_LD_TYPES.test(type));
}

function readJsonLd(doc: Document): JsonObject[] {
  const records: JsonObject[] = [];
  for (const script of Array.from(doc.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]'))) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(script.textContent ?? "");
    } catch {
      continue;
    }
    const roots = Array.isArray(parsed) ? parsed : [parsed];
    for (const root of roots) {
      if (!root || typeof root !== "object" || Array.isArray(root)) continue;
      const record = root as JsonObject;
      records.push(record);
      const graph = record["@graph"];
      if (Array.isArray(graph)) {
        for (const item of graph) {
          if (item && typeof item === "object" && !Array.isArray(item)) records.push(item as JsonObject);
        }
      }
    }
  }
  return records;
}

/**
 * With a known permalink, prefer the Article record that explicitly names it;
 * only if no record names this URL may an URL-less record serve as fallback.
 * This prevents an earlier featured/recommended Article script from hiding
 * the actual article's record later on the page.
 */
function articleLd(doc: Document, permalink?: string): JsonObject | null {
  const articles = readJsonLd(doc).filter((record) => isArticleType(record["@type"]));
  if (!permalink) return articles[0] ?? null;
  return (
    articles.find((record) => ldString(record, "url") && ldDescribesArticle(record, permalink)) ??
    articles.find((record) => !ldString(record, "url")) ??
    null
  );
}

function ldString(record: JsonObject | null, key: string): string {
  const value = record?.[key];
  return typeof value === "string" ? normalizeWhitespace(value) : "";
}

/**
 * A page's Article JSON-LD is not necessarily this post: Substack pages can
 * carry a featured/recommended article's payload too. Only trust its facts
 * (date, author, language, paywall, followers, description) when its URL is
 * the permalink we picked for this post. Records without a URL cannot be
 * attributed to another article, so those keep working.
 */
function ldDescribesArticle(ld: JsonObject | null, permalink: string): boolean {
  const raw = ldString(ld, "url");
  if (!raw) return true;
  try {
    const a = new URL(raw);
    const b = new URL(permalink);
    return (
      a.hostname.toLowerCase() === b.hostname.toLowerCase() &&
      a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}

function interactionCount(record: JsonObject): number | undefined {
  const raw = record.userInteractionCount ?? record.interactionCount;
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : undefined;
  if (typeof raw === "string") {
    const value = raw.trim();
    if (/^\d[\d,]*$/.test(value)) {
      const parsed = Number(value.replace(/,/g, ""));
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
    }
    return parseCompactCount(value);
  }
  return undefined;
}

/**
 * Substack's Article JSON-LD describes the publication's audience in
 * publisher.interactionStatistic (name "Subscribers", SubscribeAction). That is
 * the follower count we can attribute to this author; the post's own
 * interactionStatistic entries are likes/shares/comments and do not qualify.
 */
/**
 * JSON-LD type values may be a string, a {"@type": ...} object, or arrays of
 * either. Read all of them so schema.org action detection does not depend on
 * which of those legal shapes a site chooses.
 */
function schemaTypeNames(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return value.flatMap(schemaTypeNames);
  if (value && typeof value === "object") {
    const type = (value as JsonObject)["@type"];
    return schemaTypeNames(type);
  }
  return [];
}

function subscriberCount(ld: JsonObject | null): number | undefined {
  const publisher = ld?.["publisher"];
  const publishers = Array.isArray(publisher) ? publisher : publisher ? [publisher] : [];
  let best: number | undefined;
  for (const entry of publishers) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const stats = (entry as JsonObject)["interactionStatistic"];
    const entries = Array.isArray(stats) ? stats : stats ? [stats] : [];
    for (const stat of entries) {
      if (!stat || typeof stat !== "object" || Array.isArray(stat)) continue;
      const record = stat as JsonObject;
      const name = typeof record.name === "string" ? record.name.trim() : "";
      const types = schemaTypeNames(record.interactionType);
      // schema.org's action type is language-neutral. Prefer it whenever it
      // is present; the (localized) human-readable name is only a fallback
      // for pages that omit interactionType. JSON-LD allows both a bare
      // string and a {"@type": "SubscribeAction"} object.
      const followers =
        types.some((type) =>
          /^(?:subscribe|follow)action$/i.test(
            type.replace(/^https?:\/\/schema\.org\//i, "").replace(/^schema:/i, ""),
          ),
        ) ||
        (types.length === 0 &&
          SUBSTACK_FOLLOWER_NAME.test(name));
      if (!followers) continue;
      const count = interactionCount(record);
      if (count !== undefined && (best === undefined || count > best)) best = count;
    }
  }
  return best;
}

function postArticle(doc: Document): HTMLElement | null {
  // Prefer the semantic <article>: on the live post page
  // `.single-post-container` is a page wrapper that also contains comments
  // and related-post promos, and walking up to it pulled comment avatars and
  // comment images into the post's media list. Fall back to the container
  // selectors for pages whose article element is missing.
  const semantic =
    doc.querySelector<HTMLElement>("article.post, article.newsletter-post") ??
    doc.querySelector<HTMLElement>("article");
  if (semantic) return semantic;
  const explicit = doc.querySelector<HTMLElement>(".single-post-container, .post-page");
  if (explicit) return explicit;
  const canonical = resolveHref(doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href"), doc);
  let canonicalPath = "";
  try {
    canonicalPath = canonical ? new URL(canonical).pathname : "";
  } catch {
    canonicalPath = "";
  }
  const path = canonicalPath || (() => {
    try {
      return new URL(documentHref(doc)).pathname;
    } catch {
      return "";
    }
  })();
  if (/^\/p\//.test(path) || /^\/@[^/]+\/note\//.test(path)) {
    return doc.querySelector<HTMLElement>("main, [role='main']");
  }
  return null;
}

function isPostDocument(doc: Document, article: HTMLElement | null): boolean {
  const canonical = resolveHref(doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href"), doc);
  if (canonical) {
    try {
      const path = new URL(canonical).pathname;
      if (/^\/p\//.test(path) || /^\/@[^/]+\/note\//.test(path)) return true;
    } catch {
      /* fall through */
    }
  }
  if (metaContent(doc, 'meta[property="og:type"], meta[name="og:type"]').toLowerCase() === "article") return true;
  try {
    const path = new URL(documentHref(doc)).pathname;
    if (/^\/p\//.test(path) || /^\/@[^/]+\/note\//.test(path)) return true;
  } catch {
    /* fall through */
  }
  const ld = articleLd(doc);
  return Boolean(ld && (ldString(ld, "headline") || ldString(ld, "name")));
}

function rootTouchesArticle(root: ParentNode, article: HTMLElement): boolean {
  const doc = documentOf(root);
  if (root === doc || root === doc.documentElement || root === doc.body) return true;
  const node = root as Node;
  if (node === article) return true;
  try {
    if (typeof node.contains === "function" && node.contains(article)) return true;
    if (article.contains(node)) return true;
  } catch {
    /* not a Node-host root */
  }
  return false;
}


export { ARTICLE_LD_TYPES, isArticleType, readJsonLd, articleLd, ldString, ldDescribesArticle, interactionCount, schemaTypeNames, subscriberCount, postArticle, isPostDocument, rootTouchesArticle };
