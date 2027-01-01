import { buildDraft, sourceContext } from "../../../adapter";
import { normalizeWhitespace } from "../../../../text";
import { isPlatformGeneratedAlt } from "../../../alt-text";
import { parsePermalink } from "../../../../canonical";
import { extractMediaScoped } from "../../../../media";
import { captureVideoFrame, storeSnapshotBlob } from "../../../snapshot";
import type { Author, PostDraft } from "../../../../types";
// Facebook hides the real number in a "See who reacted to this" summary row
// rendered as plain count cells: [reactions, comments, shares, ...]. The
// per-reaction aria-labels ("Like: N people") only cover one reaction type,
// so the summary total must win over statsFromVisible's label scan.
const FB_STORY_PATH = /^\/stories\/\d+\/[^/]+\/?$/;
const FB_STORY_VIEWER_SELECTOR = '[aria-label="Stories viewer"]';

/**
 * Is this element the full-screen Stories viewer overlay?
 *
 * The English aria-label is kept as a fallback. Localized UIs translate that
 * label, so the safe structural equivalent is: a `role="dialog"` overlay
 * covering almost the whole viewport that contains the active card's
 * `[data-id]` node. The Stories *list* page that a direct
 * /stories/<owner>/<token>/ URL renders also has [data-id] cards, but no
 * viewport-sized dialog, so the list page stays a non-viewer item.
 */
function fbIsStoryViewer(element: Element): boolean {
  if (element.getAttribute("aria-label") === "Stories viewer") return true;
  // Structural detection only applies on the Stories URL: a viewport dialog
  // with a [data-id] on some other surface is not a Stories viewer.
  if (!FB_STORY_PATH.test(location.pathname)) return false;
  if (element.getAttribute("role") === "dialog" && element.querySelector("[data-id]")) {
    const rect = (element as HTMLElement).getBoundingClientRect?.();
    const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
    if (rect && vw > 0 && vh > 0 && rect.width >= vw * 0.9 && rect.height >= vh * 0.9) return true;
  }
  // A direct /stories/<owner>/<token>/ URL can open the story inline in the
  // page flow — no role="dialog" ancestor and no localized "Stories viewer"
  // label. The active story is still the `[data-id]` card.
  return fbIsInlineStoryCard(element);
}

/**
 * Structural signature for the inline (in-page) Stories viewer.
 *
 * The story URL gate + the phone-shaped stage + real story media are what
 * separate the active card from Stories-list thumbnails and unrelated
 * `[data-id]` nodes (both much smaller and without large media). The token
 * value itself is not inspected: it is only compared to the address-bar
 * token in fbStoryDraft.
 */
function fbIsInlineStoryCard(element: Element): boolean {
  if (!FB_STORY_PATH.test(location.pathname)) return false;
  if (!(element instanceof HTMLElement) || !element.hasAttribute("data-id")) return false;
  const rect = element.getBoundingClientRect?.();
  const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
  if (!rect || vw <= 0 || vh <= 0) return false;
  if (rect.height < vh * 0.5 || rect.width < vw * 0.2) return false;
  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    const vr = video.getBoundingClientRect?.();
    if (vr && vr.width >= 160 && vr.height >= 90) return true;
    if ((video.videoWidth ?? 0) >= 200 || (video.videoHeight ?? 0) >= 200) return true;
  }
  for (const img of Array.from(element.querySelectorAll<HTMLImageElement>("img"))) {
    const ir = img.getBoundingClientRect?.();
    if (ir && ir.width >= 200 && ir.height >= 200) return true;
    if ((img.naturalWidth ?? 0) >= 400 || (img.naturalHeight ?? 0) >= 400) return true;
  }
  return false;
}

/** Nearest enclosing Stories viewer for `element` (or the element itself). */
function fbStoryViewerOf(element: Element): HTMLElement | null {
  const labelled = element.closest<HTMLElement>(FB_STORY_VIEWER_SELECTOR);
  if (labelled) return labelled;
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (fbIsStoryViewer(current)) return current as HTMLElement;
  }
  return null;
}

/**
 * Facebook Stories live in a full-screen overlay (`[aria-label="Stories
 * viewer"]`). They are not feed cards: no role=article, no message container
 * and no permalink in the card markup — the URL is the only canonical id.
 */
function fbStoryViewer(root: ParentNode): HTMLElement | null {
  if (!FB_STORY_PATH.test(location.pathname)) return null;
  if (root instanceof Element && fbIsStoryViewer(root)) return root as HTMLElement;
  const labelled = root.querySelector<HTMLElement>(FB_STORY_VIEWER_SELECTOR);
  if (labelled) return labelled;
  for (const dialog of Array.from(root.querySelectorAll<HTMLElement>('[role="dialog"]'))) {
    if (fbIsStoryViewer(dialog)) return dialog;
  }
  // Inline viewer: the active `[data-id]` card is the viewer
  // root (its header/author anchor lives inside the card).
  for (const card of Array.from(root.querySelectorAll<HTMLElement>("[data-id]"))) {
    if (fbIsInlineStoryCard(card)) return card;
  }
  return null;
}

/**
 * The `data-id` on the active story card is `Uzpf…` (base64 of
 * `S:_ISC:<story id>`). It is present only once the card has rendered and it
 * changes on every Next; the address-bar token is the bucket's first story
 * and never changes while the reader pages through the bucket (16/16 live
 * Next presses kept the same pathname + token). Treat the card node as the
 * tracked item: each Next inserts a fresh `[data-id]` element, so the
 * engine's mutation scan tracks it and dwells on the new card.
 */
function fbStoryCardElement(viewer: HTMLElement): HTMLElement {
  return viewer.querySelector<HTMLElement>("[data-id]") ?? viewer;
}

function fbStoryDraft(viewer: HTMLElement): PostDraft | null {
  const permalink = parsePermalink(location.href, "facebook");
  if (!permalink || permalink.kind !== "story") return null;

  // The active story's header carries a profile link with the display name.
  // Navigation anchors in the archive list ("Archive", "Create a story", …)
  // are skipped; avatar links have no text and are skipped by the length check.
  let author: Author = { name: "Unknown" };
  for (const anchor of Array.from(viewer.querySelectorAll<HTMLAnchorElement>("a"))) {
    const name = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
    if (name.length < 2 || name.length > 80) continue;
    if (/^(?:facebook|archive|settings|stories|your story|create a story)/i.test(name)) continue;
    if ((anchor.getAttribute("href") ?? "").includes("/stories/")) continue;
    author = { name };
    break;
  }

  // The viewer also contains 40px avatars and the archive list's preview
  // images. A story's own photo/video is the large item, so keep only media
  // big enough to be the story canvas.
  const media = extractMediaScoped(viewer, { limit: 20 }).filter(
    (item) => item.kind === "video" || (item.width ?? 0) >= 200 || (item.height ?? 0) >= 200,
  );
  const alts = media
    .map((item) => normalizeWhitespace(item.alt ?? ""))
    .filter((alt) => alt.length >= 2 && !isPlatformGeneratedAlt(alt));
  const text = alts.join(" ") || "Story";

  // The overlay mounts an empty shell first (no author anchor, no image yet:
  // only the ~30-char navigation copy) and the card renders ~300ms later.
  // A 600ms dwell that fires inside that window used to persist author
  // "Unknown", media:[] and the "Story" placeholder; a fast close froze it.
  // Drop the shell and let the hydrated card's mutation re-track the story.
  if (author.name === "Unknown" && media.length === 0 && !viewer.querySelector("video")) return null;

  // Identity for cards after the first one in the bucket. The address-bar
  // token belongs to the bucket start; the active card's own `data-id` is a
  // real per-story id. Facebook exposes no per-card share URL: the address
  // bar stays on the bucket token, and loading /stories/<owner>/<data-id>/
  // renders the Stories list (direct navigation to the tray URL does the
  // same) instead of the viewer. These cards therefore become
  // content-derived rows without a fabricated link.
  const addressToken = permalink.externalId.slice(permalink.externalId.indexOf("-") + 1);
  // The inline viewer passes the `[data-id]` card itself as `viewer`, so
  // querySelector would not see it: read the attribute off the root first.
  const activeToken =
    (viewer.hasAttribute("data-id")
      ? viewer.getAttribute("data-id")
      : viewer.querySelector<HTMLElement>("[data-id]")?.getAttribute("data-id"))?.trim() ?? "";
  if (activeToken && activeToken !== addressToken) {
    const context = sourceContext("post", author.name !== "Unknown" ? author.name : undefined);
    const derived = buildDraft({
      platform: "facebook",
      element: viewer,
      permalink: null,
      author,
      text,
      media,
      kind: "story",
      context,
    });
    // A video story without a durable URL has media:[] and the placeholder
    // text ("Story"); buildDraft rejects that as too sparse for an unlinked
    // derived row. Build it against the bucket permalink and then keep only
    // the derived identity (no per-card URL exists) so the snapshot hook gets
    // a draft to attach the frame to.
    const fallback = derived ?? buildDraft({
      platform: "facebook",
      element: viewer,
      permalink,
      author,
      text,
      media,
      kind: "story",
      context,
    });
    if (!fallback) return null;
    return {
      ...fallback,
      externalId: `~${activeToken}`,
      idQuality: "derived",
      url: null,
      shareUrl: null,
    };
  }

  return buildDraft({
    platform: "facebook",
    element: viewer,
    permalink,
    author,
    text,
    media,
    kind: "story",
    context: sourceContext("post", author.name !== "Unknown" ? author.name : undefined),
  });
}

/**
 * Durable page URL for a snapshot-only media item (ADR 0012: `url` is the
 * context link, never a fabricated CDN URL). The opening card keeps its
 * canonical story permalink; a later card in the bucket has no per-card URL,
 * so it points at the address bar's bucket path (without the transient
 * `bucket_count`/`source` query).
 */
function fbStoryContextUrl(draft: PostDraft): string | null {
  if (draft.shareUrl) return draft.shareUrl;
  if (draft.url) return draft.url;
  try {
    const url = new URL(location.href);
    if (!FB_STORY_PATH.test(url.pathname)) return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Late snapshot pass for Facebook story videos (FB-STORY-VIDEO-MEDIA-EMPTY).
 *
 * The live viewer's videos are MSE MediaSourceHandle streams: no `src`, no
 * `currentSrc`, no poster and no `<source>` — extractMediaScoped rightly
 * finds no URL. `captureVideoFrame` grabs one frame of the active card's
 * <video>; the bytes are stored locally and referenced by content-hash key.
 * Image cards and videos that did expose a durable URL are left untouched;
 * any failed step returns null so the original draft remains the record.
 */
async function fbStorySnapshot(element: HTMLElement, draft: PostDraft): Promise<PostDraft | null> {
  if (draft.kind !== "story" || !draft.externalId) return null;
  const viewer = fbIsStoryViewer(element) ? element : fbStoryViewerOf(element);
  if (!viewer || !element.isConnected) return null;
  // The engine hands us the tracked card, but callers may pass the viewer
  // itself: resolve the active [data-id] card in either case.
  const card = element.closest<HTMLElement>("[data-id]") ?? fbStoryCardElement(viewer);
  const video = card.querySelector<HTMLVideoElement>("video");
  if (!video) return null;
  // A durable video/poster URL was already captured by extractMediaScoped.
  if (draft.media.some((item) => item.kind === "video" || item.kind === "poster")) return null;
  const durable =
    video.currentSrc ||
    video.getAttribute("src") ||
    video.querySelector("source")?.getAttribute("src") ||
    "";
  // Browsers may expose an ephemeral blob:/data: URL; that is not a durable
  // URL a later drawer visit can fetch, so it still needs a snapshot.
  if (durable.trim() && !/^(?:blob|data):/i.test(durable.trim())) return null;

  try {
    const frame = await captureVideoFrame(video);
    if (!frame || !frame.bytes || frame.bytes.size <= 0) return null;
    const key = await storeSnapshotBlob(frame.bytes);
    if (!key) return null;
    const url = fbStoryContextUrl(draft);
    if (!url) return null;
    return { ...draft, media: [...draft.media, { url, kind: "video", snapshot: key }] };
  } catch {
    // Fail-open: the text/author record was already queued and stays valid.
    return null;
  }
}



/** facebook.story-viewer — /stories/<owner>/<token>/ overlay, or inline card. */
export function fbStoryViewerDraft(element: HTMLElement): PostDraft | null {
  if (fbIsStoryViewer(element)) return fbStoryDraft(element);
  if (FB_STORY_PATH.test(location.pathname)) {
    const viewer = fbStoryViewerOf(element);
    if (viewer) return fbStoryDraft(viewer);
  }
  return null;
}

export { FB_STORY_PATH, FB_STORY_VIEWER_SELECTOR, fbIsStoryViewer, fbIsInlineStoryCard, fbStoryViewerOf, fbStoryViewer, fbStoryCardElement, fbStoryDraft, fbStoryContextUrl, fbStorySnapshot };
export type {  };
