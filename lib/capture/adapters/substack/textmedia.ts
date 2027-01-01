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
import { documentHref } from "./pages/common";

type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------ *
 * Text and media
 * ------------------------------------------------------------------ */

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

function blockText(root: HTMLElement): string {
  const parts: string[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      parts.push(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    if (element.tagName === "BR") {
      parts.push("\n");
      return;
    }
    const block = BLOCK_TAGS.has(element.tagName);
    if (block) parts.push("\n");
    for (const child of Array.from(element.childNodes)) visit(child);
    if (block) parts.push("\n");
  };
  visit(root);
  return normalizeWhitespace(
    parts
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n"),
  );
}

const REMOVE_FROM_BODY =
  "script, style, noscript, svg, canvas, button, form, input, textarea, select, [hidden], [aria-hidden='true'], [role='button'], [role='dialog'], .subscription-widget, .subscribe-widget, [class*='subscription-widget'], [class*='subscribe-widget'], [class*='paywall'], [data-testid='paywall'], .post-ufi, [class*='post-ufi'], .share-bar, [class*='share-bar']";

const POST_BODY_SELECTORS = [
  ".body.markup",
  ".post-body",
  "[data-testid='post-body']",
  ".available-content .body",
  ".available-content",
  ".markup",
];

function postBodyText(article: HTMLElement): string {
  let container: HTMLElement | null = null;
  for (const selector of POST_BODY_SELECTORS) {
    container = article.querySelector<HTMLElement>(selector);
    if (container) break;
  }
  const clone = (container ?? article).cloneNode(true) as HTMLElement;
  for (const node of Array.from(clone.querySelectorAll(REMOVE_FROM_BODY))) node.remove();
  if (!container) {
    for (const node of Array.from(
      clone.querySelectorAll(".post-header, .post-title, .subtitle, [class*='post-title'], [class*='subtitle'], [class*='post-meta']"),
    )) {
      node.remove();
    }
  }
  return blockText(clone);
}

function cleanMediaUrl(raw: string | null | undefined, doc: Document): string | null {
  const value = (raw ?? "").trim();
  if (!value || value.startsWith("data:") || value.startsWith("blob:")) return null;
  try {
    const url = new URL(value, documentHref(doc));
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function srcsetUrl(srcset: string | null | undefined, doc: Document): string | null {
  if (!srcset) return null;
  const candidates: Array<{ url: string; score: number }> = [];
  const pattern = /(\S+)\s+(\d+(?:\.\d+)?)(w|x)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(srcset)) !== null) {
    const raw = match[1]!.replace(/,$/, "");
    const absolute = cleanMediaUrl(raw, doc);
    if (!absolute) continue;
    const score = match[3]!.toLowerCase() === "w" ? Number(match[2]) : Number(match[2]) * 1000;
    candidates.push({ url: absolute, score });
  }
  if (candidates.length === 0) {
    for (const token of srcset.split(/\s+/)) {
      const raw = token.replace(/,$/, "");
      if (!/^https?:/i.test(raw) && !raw.startsWith("/")) continue;
      const absolute = cleanMediaUrl(raw, doc);
      if (absolute) candidates.push({ url: absolute, score: 0 });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url ?? null;
}

function isAvatarImage(image: HTMLImageElement, card: HTMLElement): boolean {
  const hints = `${image.getAttribute("class") ?? ""} ${image.getAttribute("alt") ?? ""}`.toLowerCase();
  if (/avatar|profile picture|profile photo|headshot/.test(hints)) return true;
  if (image.closest('[class*="reader2-post-head"]')) return true;
  // Search/reader preview cards render the publication's avatar with no
  // avatar class token and no width/height attributes — only a tiny
  // `sizes="20px"` hint marks it as an icon. Treat a single small `sizes`
  // value as an avatar too, or it gets saved as article media.
  const sizes = /^(\d+(?:\.\d+)?)px$/.exec((image.getAttribute("sizes") ?? "").trim());
  if (sizes && Number(sizes[1]) <= 48) return true;
  for (let parent = image.parentElement; parent && parent !== card.parentElement; parent = parent.parentElement) {
    // Match avatar *components* (`avatar-BFhLpM`, `quoteAvatar-BFhunv`), never
    // a container's state class such as Substack's `hasAvatar-XDSVUi`: that
    // class sits on every feed card and used to hide every preview image and
    // inline note photo in the reader feed / search results.
    const tokens = (parent.getAttribute("class") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.some((token) => /(?:^|[-_])avatar(?:[-_]|$)|^quoteavatar(?:[-_]|$)/.test(token))) return true;
    if (parent === card) break;
  }
  const width = Number(image.getAttribute("width") || 0);
  const height = Number(image.getAttribute("height") || 0);
  if (width > 0 && height > 0 && Math.min(width, height) <= 48) return true;
  const sources = [
    image.getAttribute("src"),
    image.getAttribute("srcset"),
    image.getAttribute("data-src"),
    image.getAttribute("data-srcset"),
  ]
    .filter(Boolean)
    .join(" ");
  if (isAvatarMediaUrl(sources)) return true;
  if (image.closest('a[href*="/@"]') && ((width > 0 && width <= 96) || (height > 0 && height <= 96))) return true;
  return false;
}

function substackMedia(scope: HTMLElement, doc: Document): MediaRef[] {
  const media: MediaRef[] = [];
  // A Substack video renders its own poster as a plain <img> next to a
  // <video poster="...">. Keep the poster but label it structurally so a
  // video post is not mistaken for a photo post (same rule the X/Threads
  // extractors use). Reader home tiles only show the thumbnail plus a
  // `lucide-play` play badge, with no <video> element in the DOM.
  const posterUrls = new Set<string>();
  for (const video of Array.from(scope.querySelectorAll<HTMLVideoElement>("video"))) {
    const poster = cleanMediaUrl(video.getAttribute("poster"), doc);
    if (poster) posterUrls.add(poster);
  }
  for (const image of Array.from(scope.querySelectorAll<HTMLImageElement>("img"))) {
    if (isAvatarImage(image, scope)) continue;
    // Modals on reader surfaces can embed the logged-out app promotion; those
    // images do not belong to the post.
    if (image.closest('[role="dialog"], [aria-modal="true"]')) continue;
    const candidates: Array<string | null> = [
      image.currentSrc || null,
      image.getAttribute("src"),
      image.getAttribute("data-src"),
      image.getAttribute("data-lazy-src"),
      image.getAttribute("data-original"),
      srcsetUrl(image.getAttribute("srcset"), doc),
      srcsetUrl(image.getAttribute("data-srcset"), doc),
    ];
    let url: string | null = null;
    for (const candidate of candidates) {
      url = cleanMediaUrl(candidate, doc);
      if (url) break;
    }
    if (!url || media.some((item) => item.url === url)) continue;
    let decoded = url;
    try {
      decoded = decodeURIComponent(url);
    } catch {
      /* keep the encoded value */
    }
    if (/substack\.com\/img\/(?:home_page|app_page)\//i.test(decoded)) continue;
    const playBadge = image.parentElement?.querySelector('[class*="playBadge"], svg[class*="lucide-play"]');
    const item: MediaRef = { url, kind: posterUrls.has(url) || playBadge ? "poster" : "image" };
    const alt = normalizeWhitespace(image.getAttribute("alt") ?? "");
    if (alt) item.alt = alt;
    const width = Number.parseInt(image.getAttribute("width") ?? "", 10);
    const height = Number.parseInt(image.getAttribute("height") ?? "", 10);
    if (Number.isFinite(width) && width > 0) item.width = width;
    if (Number.isFinite(height) && height > 0) item.height = height;
    media.push(item);
    if (media.length >= 24) break;
  }
  for (const poster of posterUrls) {
    if (media.some((item) => item.url === poster)) continue;
    media.push({ url: poster, kind: "poster" });
    if (media.length >= 24) break;
  }
  return media;
}

/** Video length the loaded <video> exposes in seconds (live pages only; a
 *  media element that has not loaded metadata yet reports NaN). */
function substackVideoDuration(scope: HTMLElement): number | undefined {
  for (const video of Array.from(scope.querySelectorAll<HTMLVideoElement>("video"))) {
    const duration = Number(video.duration);
    if (Number.isFinite(duration) && duration > 0) return Math.round(duration * 1000) / 1000;
  }
  return undefined;
}

export { BLOCK_TAGS, blockText, REMOVE_FROM_BODY, POST_BODY_SELECTORS, postBodyText, cleanMediaUrl, srcsetUrl, isAvatarImage, substackMedia, substackVideoDuration };
