import { pickPermalink } from "../../adapter";
import type { Permalink } from "../../../canonical";

interface VideoRef {
  id: string;
  kind: "video" | "note";
  observedUrl?: string;
}

function absoluteHref(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw, location.href);
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

function idFromUrl(raw: string | null | undefined): { id: string; kind: "video" | "note" } | null {
  if (!raw) return null;
  const match = raw.match(/\/(video|note)\/(\d{5,})(?:[/?#]|$)/);
  if (!match) return null;
  return { id: match[2]!, kind: match[1] === "note" ? "note" : "video" };
}

const WATERFALL_ITEM_ID = /^waterfall_item_(\d{5,})$/;

/**
 * Search result cards have no data attributes and no anchor: their aweme id
 * lives only in the surrounding `#waterfall_item_<aweme id>` wrapper's id.
 */
function waterfallIdOf(element: HTMLElement): string | null {
  const own = WATERFALL_ITEM_ID.exec(element.id ?? "");
  if (own) return own[1]!;
  const wrapper = element.closest<HTMLElement>('[id^="waterfall_item_"]');
  const match = wrapper ? WATERFALL_ITEM_ID.exec(wrapper.id ?? "") : null;
  return match ? match[1]! : null;
}

function idFromAttributes(element: HTMLElement): string | null {
  for (const name of ["data-aweme-id", "data-e2e-aweme-id", "data-e2e-vid"]) {
    const value = element.getAttribute(name)?.trim();
    if (value && /^\d{5,}$/.test(value)) return value;
  }
  return waterfallIdOf(element);
}

/**
 * Douyin exposes the shareable video id in several non-anchor places:
 * `data-aweme-id` on jingxuan cards, `data-e2e-vid` on the playing slide,
 * `data-e2e-aweme-id` on the detail info card, `href` attributes on plain
 * divs in the jingxuan waterfall, and the `waterfall_item_<id>` wrapper id on
 * search result cards.
 */
function videoRefFromAttributes(element: HTMLElement): VideoRef | null {
  const ownId = idFromAttributes(element);
  if (ownId) {
    const ownKind = /\/note\//.test(element.getAttribute("href") ?? "") ? "note" : "video";
    return { id: ownId, kind: ownKind };
  }
  const ownHref = idFromUrl(element.getAttribute("href"));
  if (ownHref) return { ...ownHref, observedUrl: absoluteHref(element.getAttribute("href")) };

  const nodes = [
    element,
    ...Array.from(
      element.querySelectorAll<HTMLElement>(
        '[data-aweme-id], [data-e2e-aweme-id], [data-e2e-vid], [href*="/video/"], [href*="/note/"]',
      ),
    ),
  ];
  for (const node of nodes) {
    const id = idFromAttributes(node);
    if (id) {
      const kind = /\/note\//.test(node.getAttribute("href") ?? "") ? "note" : "video";
      return { id, kind, observedUrl: absoluteHref(node.getAttribute("href")) };
    }
    const rawHref = node.getAttribute("href");
    const fromHref = idFromUrl(rawHref);
    if (fromHref) return { ...fromHref, observedUrl: absoluteHref(rawHref) };
  }
  return null;
}

function permalinkOf(element: HTMLElement): Permalink | null {
  const own = videoRefFromAttributes(element);
  const picked = pickPermalink(element, "douyin");
  if (picked && (!own || picked.info.externalId === own.id)) return picked.info;
  if (own) {
    const canonicalUrl = `https://www.douyin.com/${own.kind}/${own.id}`;
    return {
      externalId: own.id,
      canonicalUrl,
      observedUrl: own.observedUrl ?? canonicalUrl,
      kind: own.kind,
    };
  }
  return picked?.info ?? null;
}

export type { VideoRef };
export { absoluteHref, idFromUrl, idFromAttributes, videoRefFromAttributes, permalinkOf };
