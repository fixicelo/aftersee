import { buildDraft, parseCompactCount, sourceContext } from "../../../adapter";
import { normalizeWhitespace } from "../../../../text";
import { parsePermalink } from "../../../../canonical";
import type { PostDraft } from "../../../../types";
import { fbMedia } from "../reels";
import { pageTitle } from "../shared";
import { FB_NON_PROFILE_SEGMENTS } from "../profile";

/**
 * A Page's own Reels tab is a grid
 * of cover tiles, not a timeline of feed cards. It used to fall through the
 * feed-card extractor: surface "unknown", author "Unknown", text "Photo post"
 * and a `?s=fb_shorts_profile&stack_idx=0` URL. A tile's only reliable data
 * is its numeric /reel/<id>/ anchor and its poster <img>; the Page name is
 * only in the tab title ("<Page> Reels | Facebook").
 */
export function fbPageReelsHandle(pathname: string): string | null {
  const match = pathname.match(/^\/([^/]+)\/reels\/?$/);
  if (!match) return null;
  const handle = match[1]!;
  return FB_NON_PROFILE_SEGMENTS.has(handle.toLowerCase()) ? null : handle;
}

export function fbPageReelsOwner(): string | undefined {
  const title = pageTitle();
  if (!title) return undefined;
  const name = title
    .replace(/\s+reels\s*$/i, "")
    .replace(/[\s|·–—-]+$/u, "")
    .trim();
  if (!name || /^reels$/i.test(name)) return undefined;
  return name.length <= 80 ? name : undefined;
}

export function fbPageReelsTileAnchors(root: ParentNode): HTMLAnchorElement[] {
  return Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/reel/"]')).filter((anchor) =>
    /\/reel\/\d+/.test(anchor.getAttribute("href") ?? ""),
  );
}

/** facebook.page-reels-tab — one cover tile of /<page>/reels/. */
export function fbPageReelsTabDraft(element: HTMLElement): PostDraft | null {
  const anchor = element.matches('a[href*="/reel/"]')
    ? (element as HTMLAnchorElement)
    : element.querySelector<HTMLAnchorElement>('a[href*="/reel/"]');
  const href = anchor?.getAttribute("href") ?? "";
  const id = href.match(/\/reel\/(\d+)/)?.[1];
  if (!id) return null;
  const parsed = parsePermalink(`https://www.facebook.com/reel/${id}/`, "facebook");
  if (!parsed) return null;
  const media = fbMedia(element);
  if (media.length === 0) return null;
  const owner = fbPageReelsOwner();
  // The tile shows only a play count, no caption. getSnapshot() has already
  // stored the cover; "Photo post" was never truthful for a reel.
  const views = parseCompactCount(normalizeWhitespace(anchor?.innerText ?? ""));
  return buildDraft({
    platform: "facebook",
    element,
    permalink: { ...parsed, observedUrl: parsed.canonicalUrl },
    author: owner ? { name: owner } : { name: "Unknown" },
    text: "",
    media,
    kind: "reel",
    ...(views != null ? { stats: { views } } : {}),
    context: sourceContext(
      "reels",
      owner,
      `${location.origin}${location.pathname}`,
    ),
  });
}

/** Kept for the existing adapter/tests; same function as fbPageReelsTabDraft. */
export const fbReelTileDraft = fbPageReelsTabDraft;
