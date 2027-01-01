import { safeHttpUrl } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { LinkPreview } from "../../../types";

/** Threads wraps outbound link-card URLs in `l.threads.com/?u=<target>`. */
function outboundFrom(element: HTMLElement): string | undefined {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    let url: URL;
    try {
      url = new URL(anchor.getAttribute("href") ?? "", "https://www.threads.com");
    } catch {
      continue;
    }
    if (!/(?:^|\.)threads\.(?:com|net)$/i.test(url.hostname)) continue;
    const target = url.searchParams.get("u");
    if (!target) continue;
    const clean = safeHttpUrl(target);
    if (!clean) continue;
    try {
      if (/(?:^|\.)threads\.(?:com|net)$/i.test(new URL(clean).hostname)) continue;
    } catch {
      continue;
    }
    return clean;
  }
  return undefined;
}

const MAX_PREVIEW_TITLE = 240;
const MAX_PREVIEW_DESCRIPTION = 600;
const MAX_PREVIEW_SITE_NAME = 80;

/**
 * The link card Threads renders under a post: one outbound `l.threads.com`
 * anchor that holds the preview image, the site domain and the page title.
 * An inline mention link is the same kind of anchor but has no `<img>` and is
 * not a card, so it is skipped.
 */
function linkPreviewOf(element: HTMLElement, quote?: HTMLElement | null): LinkPreview | undefined {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (quote?.contains(anchor)) continue;
    let url: URL;
    try {
      url = new URL(anchor.getAttribute("href") ?? "", "https://www.threads.com");
    } catch {
      continue;
    }
    if (!/(?:^|\.)threads\.(?:com|net)$/i.test(url.hostname)) continue;
    if (!url.searchParams.get("u")) continue;
    const image = anchor.querySelector<HTMLImageElement>("img[src]");
    if (!image) continue;

    const lines: string[] = [];
    for (const node of Array.from(anchor.querySelectorAll<HTMLElement>("*"))) {
      if (node.children.length > 0) continue;
      const text = normalizeWhitespace(node.textContent ?? "");
      if (text) lines.push(text);
    }
    let siteName: string | undefined;
    const rest: string[] = [];
    for (const line of lines) {
      const isSite =
        !siteName && line.length <= MAX_PREVIEW_SITE_NAME && /^[^\s]+\.[^\s]+$/.test(line);
      if (isSite) siteName = line;
      else rest.push(line);
    }
    const title = (rest[0] ?? normalizeWhitespace(image.alt ?? "")).slice(0, MAX_PREVIEW_TITLE) || undefined;
    const description = rest.slice(1).join("\n").trim().slice(0, MAX_PREVIEW_DESCRIPTION) || undefined;
    const src = safeHttpUrl(image.getAttribute("src") ?? "") ?? undefined;
    if (!title && !description && !siteName && !src) continue;
    return { title, description, siteName, image: src };
  }
  return undefined;
}

export { outboundFrom, MAX_PREVIEW_TITLE, MAX_PREVIEW_DESCRIPTION, MAX_PREVIEW_SITE_NAME, linkPreviewOf };
