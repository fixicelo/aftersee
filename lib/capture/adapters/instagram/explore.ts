import {
  authorIdFromHref,
  buildDraft,
  findCardsByPermalinks,
  genericText,
  isPlausibleAuthor,
  parseCompactCount,
  pickAuthor,
  sourceContext,
  usableAvatarUrl,
  type PlatformAdapter,
  type StatField,
} from "../../adapter";
import { normalizeWhitespace, stripTruncation } from "../../../text";
import { extractMediaScoped, mediaDedupeKey } from "../../../media";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import { instagramShortcodeTime } from "../../id-time";
import type { MediaRef } from "../../../types";
import { parsePermalink, type Permalink } from "../../../canonical";
import { detectAdSignals } from "../../flags";
import { parseFollowerLabel } from "../../../profiles";
import type { Author, PostDraft, PostStats, Surface } from "../../../types";
import { withIgPoster } from "./stats";
import { parseIgAnchor } from "./author";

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
 * Pages whose post grid renders each tile as the post's own whole-tile anchor
 * (no <article>, no header, no caption node): the Explore grid and a profile's
 * post grid (`/<handle>/`). Both are the same DOM shape, so they share one
 * tile reader — feed cards keep their <article> path.
 */
function igTileGridPath(pathname: string): boolean {
  if (EXPLORE_PAGE.test(pathname)) return true;
  const match = /^\/([^/]+)\/?$/.exec(pathname);
  if (!match) return false;
  return !RESERVED_PROFILE_SEGMENTS.has((match[1] ?? "").toLowerCase());
}

function notNested(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(ITEM_SELECTOR));
}

/**
 * Explore's desktop grid renders each tile as the post's own whole-tile
 * anchor: an <img alt="…caption…"> for photos or a muted autoplay <video>
 * for reels. There is no <article>, header or caption node to read, so the
 * tile anchor is the item.
 */
function exploreTiles(root: ParentNode): HTMLElement[] {
  const anchors: HTMLAnchorElement[] = [];
  if (root instanceof Element && root.matches("a[href]")) anchors.push(root as HTMLAnchorElement);
  anchors.push(...Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/p/"], a[href*="/reel/"]')));
  const tiles: HTMLElement[] = [];
  const seen = new Set<Element>();
  for (const anchor of anchors) {
    if (seen.has(anchor)) continue;
    seen.add(anchor);
    if (!anchor.querySelector("img, video, picture")) continue;
    if (anchor.closest("article")) continue;
    if (!parseIgAnchor(anchor)) continue;
    tiles.push(anchor);
  }
  return tiles;
}

export interface IgExploreMeta {
  username: string;
  fullName: string;
  userId?: string;
  caption: string;
  takenAt: number | null;
  likes?: number;
  comments?: number;
  views?: number;
  poster?: string;
  posterWidth?: number;
  posterHeight?: number;
  avatar?: string;
  verified: boolean;
  durationSec?: number;
}

/**
 * The Explore grid's DOM only has the tile anchor and the video file. The
 * logged-in page also ships its GraphQL payload as <script type="application/
 * json"> (with the response body itself a JSON string), where every media
 * object carries the author, caption, taken_at, counts and a poster URL.
 * Read the post's own metadata from there instead of storing "Unknown".
 */
let igExploreMetaCache: { key: string; byCode: Map<string, IgExploreMeta> } | null = null;

function igMetaNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function collectIgExploreMeta(
  node: unknown,
  byCode: Map<string, IgExploreMeta>,
  depth: number,
): void {
  if (depth > 30 || node == null) return;
  if (typeof node === "string") {
    // The GraphQL response is embedded as a JSON string inside the script JSON.
    if (node.length > 2000 && (node.startsWith('{"') || node.startsWith("["))) {
      try {
        collectIgExploreMeta(JSON.parse(node), byCode, depth + 1);
      } catch {
        /* not JSON */
      }
    }
    return;
  }
  if (typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const value of node) collectIgExploreMeta(value, byCode, depth + 1);
    return;
  }
  const record = node as Record<string, unknown>;
  const user = record.user;
  if (
    typeof record.code === "string" &&
    user &&
    typeof user === "object" &&
    typeof (user as Record<string, unknown>).username === "string" &&
    record.media_type !== undefined
  ) {
    if (!byCode.has(record.code)) {
      const u = user as Record<string, unknown>;
      const caption = record.caption as { text?: unknown } | undefined;
      const candidates = (record.image_versions2 as { candidates?: unknown } | undefined)?.candidates;
      const first = Array.isArray(candidates)
        ? (candidates[0] as Record<string, unknown> | undefined)
        : undefined;
      byCode.set(record.code, {
        username: u.username as string,
        fullName: typeof u.full_name === "string" ? u.full_name : "",
        userId: typeof u.pk === "string" ? u.pk : typeof u.id === "string" ? u.id : undefined,
        caption: typeof caption?.text === "string" ? caption.text : "",
        takenAt: igMetaNumber(record.taken_at) ?? null,
        likes: igMetaNumber(record.like_count),
        comments: igMetaNumber(record.comment_count),
        views: igMetaNumber(record.play_count) ?? igMetaNumber(record.ig_play_count),
        poster: typeof first?.url === "string" ? first.url : undefined,
        posterWidth: igMetaNumber(first?.width),
        posterHeight: igMetaNumber(first?.height),
        avatar: usableAvatarUrl(typeof u.profile_pic_url === "string" ? u.profile_pic_url : null),
        verified: u.is_verified === true,
        durationSec: igMetaNumber(record.video_duration),
      });
    }
    return;
  }
  for (const value of Object.values(record)) collectIgExploreMeta(value, byCode, depth + 1);
}

function igExploreMetaFor(code: string | null | undefined): IgExploreMeta | null {
  if (!code || typeof document === "undefined") return null;
  const scripts = Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="application/json"]'));
  const key = scripts
    .map((script) => {
      const text = script.textContent ?? "";
      return `${text.length}:${text.slice(0, 64)}`;
    })
    .join("|");
  if (igExploreMetaCache?.key !== key) {
    const byCode = new Map<string, IgExploreMeta>();
    for (const script of scripts) {
      const raw = script.textContent ?? "";
      if (raw.length < 1000) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      collectIgExploreMeta(parsed, byCode, 0);
    }
    igExploreMetaCache = { key, byCode };
  }
  return igExploreMetaCache.byCode.get(code) ?? null;
}

/* -------------------------------------------------------------------------- */
/* Explore tiles that arrive after scrolling                                  */
/* -------------------------------------------------------------------------- */

function igRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * `instagram.com/p/<code>/embed/captioned/` ships the same media object as
 * `gql_data.shortcode_media`, but as a JSON string inside a `contextJSON`
 * property of a ServerJS script. Parse that string only — never evaluate any
 * page script.
 */
export function parseInstagramEmbedMeta(html: string): IgExploreMeta | null {
  return parseInstagramEmbedContext(html) ?? parseInstagramEmbedMarkup(html);
}

function parseInstagramEmbedContext(html: string): IgExploreMeta | null {
  const marker = html.indexOf('"contextJSON"');
  if (marker < 0) return null;
  const colon = html.indexOf(":", marker + 13);
  const start = colon < 0 ? -1 : html.indexOf('"', colon + 1);
  if (start < 0) return null;
  let end = start + 1;
  while (end < html.length) {
    if (html[end] === '"' && html[end - 1] !== "\\") break;
    end += 1;
  }
  if (end >= html.length) return null;
  let data: { gql_data?: { shortcode_media?: unknown } };
  try {
    const literal: unknown = JSON.parse(html.slice(start, end + 1));
    if (typeof literal !== "string") return null;
    data = JSON.parse(literal) as { gql_data?: { shortcode_media?: unknown } };
  } catch {
    return null;
  }
  const media = igRecord(data?.gql_data?.shortcode_media);
  const owner = igRecord(media.owner);
  const username = typeof owner.username === "string" ? owner.username : "";
  if (!username) return null;
  const captionEdges = igRecord(media.edge_media_to_caption).edges;
  const firstCaption = Array.isArray(captionEdges) ? igRecord(igRecord(captionEdges[0]).node) : {};
  const dimensions = igRecord(media.dimensions);
  const poster =
    typeof media.display_url === "string"
      ? media.display_url
      : typeof media.thumbnail_src === "string"
        ? media.thumbnail_src
        : undefined;
  return {
    username,
    fullName: typeof owner.full_name === "string" ? owner.full_name : "",
    userId: typeof owner.id === "string" ? owner.id : undefined,
    caption: typeof firstCaption.text === "string" ? firstCaption.text : "",
    // The embed page has no taken_at: never guess it from the shortcode alone.
    takenAt: null,
    likes: igMetaNumber(igRecord(media.edge_liked_by).count),
    comments: igMetaNumber(igRecord(media.edge_media_to_comment).count),
    views: igMetaNumber(media.video_view_count),
    poster,
    posterWidth: igMetaNumber(dimensions.width),
    posterHeight: igMetaNumber(dimensions.height),
    avatar: usableAvatarUrl(
      typeof owner.profile_pic_url === "string" ? owner.profile_pic_url : null,
    ),
    verified: owner.is_verified === true,
    durationSec: igMetaNumber(media.video_duration),
  };
}

/**
 * Some photo posts answer the embed URL with `"contextJSON":null`, but still
 * render the caption block and the username in plain markup. Use that rather
 * than leaving the tile as Unknown. Counts and taken_at are not in this fallback.
 */
function parseInstagramEmbedMarkup(html: string): IgExploreMeta | null {
  if (!html || typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const username =
    doc.querySelector(".UsernameText")?.textContent?.trim() ||
    doc.querySelector(".CaptionUsername")?.textContent?.trim() ||
    "";
  if (!username) return null;
  const captionEl = doc.querySelector(".Caption");
  let caption = "";
  if (captionEl) {
    const clone = captionEl.cloneNode(true) as Element;
    for (const noisy of clone.querySelectorAll(".CaptionUsername, .CaptionComments")) noisy.remove();
    caption = normalizeWhitespace(clone.textContent ?? "");
  }
  return { username, fullName: "", caption, takenAt: null, verified: false };
}

const igEmbedMetaCache = new Map<string, Promise<IgExploreMeta | null>>();
let igEmbedQueue: Promise<void> = Promise.resolve();

/** Fetch the public embed page — serialised so a fast scroll cannot flood IG. */
function igExploreMetaFromEmbed(code: string): Promise<IgExploreMeta | null> {
  const cached = igEmbedMetaCache.get(code);
  if (cached) return cached;
  const task = igEmbedQueue.then(async () => {
    try {
      const response = await fetch(`${IG_ORIGIN}/p/${encodeURIComponent(code)}/embed/captioned/`, {
        credentials: "include",
      });
      if (!response.ok) return null;
      return parseInstagramEmbedMeta(await response.text());
    } catch {
      return null;
    }
  });
  igEmbedQueue = task.then(
    () => undefined,
    () => undefined,
  );
  igEmbedMetaCache.set(code, task);
  return task;
}

function withIgExploreMeta(draft: PostDraft, meta: IgExploreMeta): PostDraft {
  const next: PostDraft = { ...draft };
  const username = normalizeWhitespace(meta.username);
  if (username) {
    // Merge instead of replacing: an embed payload that omits a field must not
    // erase metadata the draft already has (e.g. a DOM-verified badge or id).
    next.author = {
      ...draft.author,
      name: meta.fullName.trim() || username,
      handle: username,
      url: `${IG_ORIGIN}/${username}/`,
      id: meta.userId ?? draft.author.id,
      avatar: meta.avatar ?? draft.author.avatar,
      verified: meta.verified === true || draft.author.verified === true ? true : undefined,
    };
    // An Explore draft has no author in the DOM, so `extract` had to fall back
    // to "Unknown" as the location source. Once the embed names the author, the
    // breadcrumb must not read "Instagram › Explore › Unknown".
    next.context = { ...draft.context, sourceName: next.author.name };
  }
  const caption = normalizeWhitespace(meta.caption);
  if (caption) {
    // A visible translation is `text`; the embed only has the original. Do not
    // apply the "payload caption wins" rule, or the translated text is lost.
    // (An untranslated tile still prefers the payload caption, including the
    // shorter embed caption pinned by the profile-tile tests.)
    const translatedVisible = Boolean(draft.text && (draft.translatedFrom || draft.sourceText));
    if (translatedVisible) {
      if (!draft.sourceText) next.sourceText = caption;
    } else {
      next.text = caption;
    }
  }
  if (meta.poster) {
    next.media = withIgPoster(next.media, {
      url: meta.poster,
      kind: "poster",
      width: meta.posterWidth,
      height: meta.posterHeight,
    });
  }
  const metaStats: PostStats = {};
  if (meta.likes !== undefined) metaStats.reactions = meta.likes;
  if (meta.comments !== undefined) metaStats.comments = meta.comments;
  if (meta.views !== undefined) metaStats.views = meta.views;
  if (Object.keys(metaStats).length > 0) next.stats = { ...next.stats, ...metaStats };
  if (meta.durationSec !== undefined) next.durationSec = meta.durationSec;
  if (meta.takenAt) next.postedAt = meta.takenAt * 1000;
  return next;
}

/**
 * A feed video's DOM has a blob: stream and no poster <img> until playback,
 * so its only durable cover is on the public embed page. The draft already
 * carries the DOM's author, caption and counts — apply just the missing cover
 * rather than overwriting them with the embed's (sometimes older) fields.
 */
function withIgVideoPoster(draft: PostDraft, meta: IgExploreMeta): PostDraft | null {
  if (!meta.poster) return null;
  const media = withIgPoster(draft.media, {
    url: meta.poster,
    kind: "poster",
    width: meta.posterWidth,
    height: meta.posterHeight,
  });
  if (media === draft.media) return null;
  return {
    ...draft,
    media,
  };
}


export { igTileGridPath, notNested, exploreTiles, igMetaNumber, collectIgExploreMeta, igExploreMetaFor, igRecord, parseInstagramEmbedContext, parseInstagramEmbedMarkup, igEmbedMetaCache, igExploreMetaFromEmbed, withIgExploreMeta, withIgVideoPoster };
