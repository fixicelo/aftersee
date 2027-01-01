import {
  auditStructuredDiscovery,
  authorIdFromHref,
  buildDraft,
  discoverWithFallback,
  findCardsByPermalinks,
  genericText,
  isPlausibleAuthor,
  parseCompactCount,
  pickAuthor,
  sourceContext,
  structuredItemDiscovery,
  usableAvatarUrl,
  type ItemDiscoveryOptions,
  type ItemDiscoveryResult,
  type PlatformAdapter,
  type StatField,
} from "../../adapter";
import { normalizeWhitespace, stripTruncation } from "../../../text";
import { isPlatformGeneratedAlt } from "../../alt-text";
import { extractMediaScoped, mediaDedupeKey } from "../../../media";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import { instagramShortcodeTime } from "../../id-time";
import type { MediaRef } from "../../../types";
import { IG_TEXT_FIELD, currentPostRef, igAuthor, igProfileHandle } from "./author";
import { exploreTiles, igTileGridPath, notNested } from "./explore";
import { instagramFallbackItems, isInstagramFallbackCard } from "./fallback";
import { reelWatchContainer } from "./stats";
import { igPosted } from "./time";
import { parsePermalink, type Permalink } from "../../../canonical";
import { detectAdSignals } from "../../flags";
import { parseFollowerLabel } from "../../../profiles";
import type { Author, PostDraft, PostStats, Surface } from "../../../types";

const IG_ORIGIN = "https://www.instagram.com";

const ITEM_SELECTOR = "article";
/** Soundtrack pages: `/reels/audio/<id>/` is shared by many reels, not a post. */
const AUDIO_PAGE = /^\/reels?\/audio(?:\/|$)/i;
/** A bare reels shelf has no post of its own; every anchor on it is a suggestion. */
const SHELF_PAGE = /^\/(?:explore\/)?reels?\/?$/i;
/** The Explore grid (and its hashtag pages): tiles are bare post anchors. */
const EXPLORE_PAGE = /^\/explore(?:\/|$)/i;
/** A single reel watch page: `/reel/<code>/` (or `/reels/<code>/`). */
const WATCH_PAGE = /^\/(?:(?:[^/]+)\/)?reels?\/([A-Za-z0-9_-]+)\/?$/i;
/** A single story viewer slide: `/stories/<username>/<numeric id>/`. */
const STORY_PAGE = /^\/stories\/[^/]+\/\d+\/?$/i;
/** A base post permalink with an optional username prefix and trailing slash. */
const BASE_POST_HREF = /^\/(?:([^/]+)\/)?(p|reels?)\/([A-Za-z0-9_-]+)(?:\/(.*))?\/?$/i;
/** Any post-ish path, including comment/liked_by suffixes. */
const POST_PATH = /^\/(?:([^/]+)\/)?(p|reels?)\/([A-Za-z0-9_-]+)(?:\/|$)/i;
const RESERVED_CODES = new Set([
  "audio",
  "explore",
  "direct",
  "tags",
  "stories",
  "invite",
  "emoji",
  "web",
  "developer",
  "legal",
  "about",
  "accounts",
  "session",
  "challenge",
  "reel",
  "reels",
  "p",
  "tv",
]);
const RESERVED_PROFILE_SEGMENTS = new Set([
  "p",
  "reel",
  "reels",
  "explore",
  "direct",
  "stories",
  "accounts",
  "about",
  "developer",
  "legal",
  "tags",
  "audio",
  "tv",
  "web",
  "invite",
  "challenge",
  "session",
]);

/**
 * Instagram Stories open as a full-screen viewer stacked over the feed: the
 * feed's own <article>s stay in the DOM behind the overlay, so a story must
 * be anchored to its active slide, never to those articles. The reply box
 * ("Reply to <handle>…") exists only in the active slide; climb from it to
 * the largest ancestor that still has one reply box and at most one
 * `/stories/` link (the viewer wrapper holds the preview slides' links).
 * That gives the slide with the current photo/video, header and time,
 * without the other slides' media.
 */
function igStorySlide(root: ParentNode): HTMLElement | null {
  if (!STORY_PAGE.test(location.pathname)) return null;
  if (root instanceof HTMLElement && root.matches(IG_TEXT_FIELD)) return null;
  const reply = root.querySelector<HTMLElement>(IG_TEXT_FIELD);
  if (!reply) return null;
  const replies = IG_TEXT_FIELD;
  let node: HTMLElement | null = reply.parentElement;
  while (node && node.parentElement && node.parentElement !== node.ownerDocument.body) {
    const parent = node.parentElement;
    // The viewer wrapper holds many preview slides (and their /stories/
    // links); the active slide holds one reply box and at most its own one
    // story link. Climb only while the parent still looks like one slide.
    if (parent.querySelectorAll(replies).length !== 1) break;
    if (parent.querySelectorAll('a[href*="/stories/"]').length > 1) break;
    node = parent;
  }
  if (!node || node === node.ownerDocument.body || node === node.ownerDocument.documentElement) return null;
  // A slide has one reply box; anything larger is the whole viewer (all the
  // preview slides), and anything with several story links is not a slide.
  if (node.querySelectorAll(replies).length !== 1) return null;
  if (node.querySelectorAll('a[href*="/stories/"]').length > 1) return null;
  return node;
}

/** The story's own permalink: the active slide's link, else the viewer URL. */
function igStoryPermalink(slide: HTMLElement, handle: string | undefined): Permalink | null {
  for (const anchor of Array.from(slide.querySelectorAll<HTMLAnchorElement>('a[href*="/stories/"]'))) {
    const href = anchor.getAttribute("href") ?? "";
    if (!href) continue;
    let absolute: string;
    try {
      absolute = new URL(href, IG_ORIGIN).href;
    } catch {
      continue;
    }
    const parsed = parsePermalink(absolute, "instagram");
    if (parsed?.kind === "story") return parsed;
  }
  // Resolve against the Instagram origin: the document origin can stay on the
  // previous host after history.replaceState; the path identifies the story.
  const current = parsePermalink(`${IG_ORIGIN}${location.pathname}`, "instagram");
  if (current?.kind !== "story") return null;
  // The viewer advances the URL a moment before the slide finishes its
  // transition. Never label the old slide with the next story's id.
  if (handle && !current.canonicalUrl.toLowerCase().includes(`/stories/${handle.toLowerCase()}/`)) return null;
  return current;
}

/**
 * Story header links have no `<header>` wrapper: the name anchor has the
 * text and the avatar anchor's img has an empty alt, so the usual
 * "<handle>'s profile picture" fallback finds nothing. Match the same
 * profile anchor's image back by handle.
 */
function igStoryAuthor(slide: HTMLElement): Author {
  const author = igAuthor(slide);
  if (author.avatar || author.name === "Unknown" || !author.handle) return author;
  const handle = author.handle.toLowerCase();
  for (const anchor of Array.from(slide.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const profile = igProfileHandle(anchor);
    if (!profile || profile.handle.toLowerCase() !== handle) continue;
    const image = anchor.querySelector("img");
    const avatar = usableAvatarUrl(image?.getAttribute("src") || image?.currentSrc || null);
    if (avatar) return { ...author, avatar };
  }
  return author;
}

function igStoryDraft(slide: HTMLElement): PostDraft | null {
  const author = igStoryAuthor(slide);
  const permalink = igStoryPermalink(slide, author.handle);
  if (!permalink) return null;
  // The story's own photo/video is the media on the slide; the avatar image
  // lives inside the author's profile anchor and is not part of the story.
  const media = extractMediaScoped(slide, {
    limit: 12,
    filterElement: (node) => {
      const anchor = node.closest("a[href]");
      if (!anchor || anchor === slide) return true;
      const href = anchor.getAttribute("href") ?? "";
      if (href.includes("/stories/")) return true;
      return igProfileHandle(anchor as HTMLAnchorElement) === null;
    },
  });
  // A story video served from a blob: (or empty) URL has no durable media
  // URL, so extractMediaScoped drops it and the synchronous draft would carry
  // media: []. Keep one placeholder MediaRef anchored at the story's durable
  // permalink so extraction itself knows the slide has media (and the popup
  // self-test reports it); igStoryVideoSnapshot upgrades this exact entry
  // with the captured frame's content-hash key.
  const video = slide.querySelector<HTMLVideoElement>("video");
  if (video && !media.some((item) => item.kind === "video")) {
    const sources = [
      video.currentSrc,
      video.getAttribute("src") ?? "",
      ...Array.from(video.querySelectorAll<HTMLSourceElement>("source")).map(
        (source) => source.getAttribute("src") ?? "",
      ),
    ]
      .map((value) => value.trim())
      .filter(Boolean);
    // Only blob:/data:/empty sources need a snapshot placeholder: a durable
    // http(s) video URL is already captured by extractMediaScoped.
    if (!sources.some((value) => /^https?:\/\//i.test(value))) {
      media.push({ url: permalink.canonicalUrl, kind: "video" });
    }
  }
  const durationSec =
    video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
  const alts = media
    .map((item) => normalizeWhitespace(item.alt ?? ""))
    .filter((alt) => alt.length >= 2 && !isPlatformGeneratedAlt(alt));
  const text = alts.join(" ") || "Story";
  const posted = igPosted(slide, permalink.externalId);
  return buildDraft({
    platform: "instagram",
    element: slide,
    permalink,
    author,
    text,
    media,
    kind: "story",
    context: sourceContext("post", author.name !== "Unknown" ? author.name : undefined),
    postedAt: posted.at ?? undefined,
    postedLabel: posted.label ?? undefined,
    durationSec,
  });
}

/**
 * Instagram's DOM is the least semantic of the three: classes are hashed, but
 * `article`, `header`, `h1` (caption) and `/p/`, `/reel/` anchors are stable.
 */
function igFindItems(root: ParentNode): HTMLElement[] {
  return discoverIgFindItems(root).items;
}

function discoverIgFindItems(root: ParentNode, options: ItemDiscoveryOptions = {}): ItemDiscoveryResult {
  // A soundtrack page lists reels that use the audio; capturing it as a post
  // would collide every reel under the shared `/reels/audio/<id>/` URL.
  if (AUDIO_PAGE.test(location.pathname)) return structuredItemDiscovery([]);
  // The `/reels/` shelf is a grid of suggestions/other posts, never a post
  // of its own. Anything captured there is navigation chrome.
  if (SHELF_PAGE.test(location.pathname)) return structuredItemDiscovery([]);

  // A story viewer is one item: its active slide. The feed behind the
  // overlay (still full of <article> cards) must not be captured under the
  // story's URL. While the viewer is still resolving its numeric story id
  // (/stories/<user>/) there is no slide yet: return nothing, never the feed.
  if (/^\/stories(?:\/|$)/i.test(location.pathname)) {
    const slide = STORY_PAGE.test(location.pathname) ? igStorySlide(root) : null;
    return structuredItemDiscovery(slide ? [slide] : []);
  }

  // A single reel watch page: anchor the item to the active reel's own
  // container, not to the surrounding feed of suggested reels.
  if (WATCH_PAGE.test(location.pathname)) {
    const container = reelWatchContainer(root);
    return structuredItemDiscovery(container ? [container] : []);
  }

  const articles = notNested(Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)));

  // The Explore and profile grids have no <article>: every tile is a bare
  // post anchor.
  const tiles = igTileGridPath(location.pathname) ? exploreTiles(root) : [];
  const primary = articles.length > 0 ? articles : tiles;
  const fallback = () => {
    const current = currentPostRef();
    if (current) {
      const cards = findCardsByPermalinks(root, "instagram", {
        onlyExternalId: current.code,
        minHeight: 100,
        minText: 20,
        accept: isInstagramFallbackCard,
      });
      if (cards.length > 0) return cards.slice(0, 1);
    }
    return instagramFallbackItems(root);
  };
  if (primary.length > 0) {
    return auditStructuredDiscovery(structuredItemDiscovery(primary), fallback, {
      coverage: options.coverage,
    });
  }

  // Direct post/reel pages no longer render an <article>. Anchor the card to
  // the shortcode in the URL so comments and "more posts" cannot win.
  return discoverWithFallback(
    () => [],
    fallback,
    { candidates: articles.length + tiles.length, accepted: 0, coverage: options.coverage },
  );
}

/**
 * A story slide's video is served from a `blob:` stream (or has no src at
 * all), which cleanUrl() drops: the video story would otherwise keep
 * media: []. Attach one same-page frame as a local snapshot instead — its
 * MediaRef.url is the story's durable permalink (ADR 0012) and snapshot is
 * the returned content-hash key. Image slides and URL-backed videos are
 * untouched, and any failed capture leaves the draft as extracted.
 */
async function igStoryVideoSnapshot(element: HTMLElement, draft: PostDraft): Promise<PostDraft | null> {
  if (draft.platform !== "instagram" || draft.kind !== "story") return null;
  if (!STORY_PAGE.test(location.pathname)) return null;
  const video = element.querySelector<HTMLVideoElement>("video");
  if (!video) return null;
  const sources = [
    video.currentSrc,
    video.getAttribute("src") ?? "",
    ...Array.from(video.querySelectorAll<HTMLSourceElement>("source")).map(
      (source) => source.getAttribute("src") ?? "",
    ),
  ]
    .map((value) => value.trim())
    .filter(Boolean);
  // Only blob:/empty URLs have no durable media. A real URL was already
  // captured by extractMediaScoped; adding a frame would only duplicate it.
  if (sources.some((value) => /^https?:\/\//i.test(value))) return null;
  // Never stack snapshots: an enrichment (or a repeated call) may already
  // carry one.
  if (draft.media.some((item) => Boolean(item.snapshot))) return null;
  const durableUrl = draft.shareUrl ?? draft.url;
  if (!durableUrl) return null;
  try {
    const frame = await captureVideoFrame(video);
    if (!frame) return null;
    const key = await storeSnapshotBlob(frame.bytes);
    if (!key) return null;
    const next = [...draft.media];
    // A poster attribute is a durable URL when present: keep it beside the
    // snapshot video unless the normal media pass already captured it.
    const poster = video.getAttribute("poster");
    if (poster) {
      let posterUrl: string | null = null;
      try {
        posterUrl = new URL(poster, location.href).href;
      } catch {
        posterUrl = null;
      }
      if (posterUrl && /^https?:\/\//i.test(posterUrl) && !next.some((item) => item.kind === "poster")) {
        next.unshift({ url: posterUrl, kind: "poster" });
      }
    }
    // Extraction records a placeholder video MediaRef at the durable story
    // URL; upgrade it in place instead of stacking a duplicate entry. Drafts
    // captured before the placeholder existed still get the appended ref.
    const placeholder = next.findIndex(
      (item) => item.kind === "video" && !item.snapshot && item.url === durableUrl,
    );
    const snapshotRef: MediaRef = { url: durableUrl, kind: "video", snapshot: key };
    if (placeholder >= 0) next[placeholder] = snapshotRef;
    else next.push(snapshotRef);
    // Metadata can arrive after the synchronous extract read the slide: fill
    // the duration on the enrichment pass when it was not known yet.
    const durationSec =
      draft.durationSec ??
      (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined);
    return { ...draft, media: next, ...(durationSec !== undefined ? { durationSec } : {}) };
  } catch {
    return null;
  }
}


export { igStorySlide, igStoryPermalink, igStoryAuthor, igStoryDraft, igFindItems, discoverIgFindItems, igStoryVideoSnapshot };
