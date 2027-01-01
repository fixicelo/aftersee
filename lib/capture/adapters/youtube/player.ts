import {
  authorIdFromHref,
  buildDraft,
  mediaFor,
  parseCompactCount,
  pickAuthor,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { isYoutubeLogoPlaceholder } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";

const CARD_SELECTOR =
  "ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, " +
  "yt-lockup-view-model, ytm-shorts-lockup-view-model, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-item-renderer";
const ITEM_SELECTOR = `${CARD_SELECTOR}, ytd-watch-metadata`;

interface PlayerThumbnail {
  url?: unknown;
}

interface PlayerVideoDetails {
  videoId?: unknown;
  title?: unknown;
  channelId?: unknown;
  viewCount?: unknown;
  author?: unknown;
  thumbnail?: { thumbnails?: unknown };
  shortDescription?: unknown;
  lengthSeconds?: unknown;
  defaultAudioLanguage?: unknown;
  keywords?: unknown;
  isLiveContent?: unknown;
}

interface PlayerMicroformat {
  publishDate?: unknown;
  uploadDate?: unknown;
  viewCount?: unknown;
  ownerChannelName?: unknown;
  ownerProfileUrl?: unknown;
  thumbnail?: { thumbnails?: unknown };
  lengthSeconds?: unknown;
  likeCount?: unknown;
  defaultAudioLanguage?: unknown;
  description?: unknown;
  category?: unknown;
  isFamilySafe?: unknown;
}

interface PlayerCaptionTrack {
  languageCode?: unknown;
  kind?: unknown;
}

interface PlayerResponse {
  videoDetails?: PlayerVideoDetails;
  microformat?: { playerMicroformatRenderer?: PlayerMicroformat };
  captions?: {
    playerCaptionsTracklistRenderer?: { captionTracks?: unknown };
  };
}

interface InlinePlayerCache {
  document: Document;
  signature: string;
  players: PlayerResponse[];
}

let inlinePlayerCache: InlinePlayerCache | null = null;

function outermost(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(ITEM_SELECTOR));
}

function surfaceOf(href: string): Surface {
  let path = "/";
  try {
    path = new URL(href).pathname;
  } catch {
    path = "/";
  }
  if (path === "/watch") return "post";
  if (path.startsWith("/results")) return "search";
  if (/^\/(?:@|channel\/|c\/|user\/)/.test(path)) return "profile";
  if (path.startsWith("/shorts")) return "reels";
  if (path.startsWith("/feed/")) return "home";
  return "home";
}

function watchPermalink(): Permalink | null {
  return parsePermalink(location.href, "youtube");
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Bracket-match one JSON object starting at `start` (strings may hold braces). */
function sliceJsonObject(text: string, start: number): string | null {
  if (text[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/** Find `name = {...}` assignments and return each balanced JSON slice. */
function jsonObjectAssignments(text: string, name: string): string[] {
  const slices: string[] = [];
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf(name, from);
    if (index < 0) break;
    from = index + name.length;
    let cursor = from;
    while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
    if (text[cursor] !== "=") continue;
    cursor += 1;
    while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
    if (text[cursor] !== "{") continue;
    const slice = sliceJsonObject(text, cursor);
    if (!slice) continue;
    slices.push(slice);
    from = cursor + slice.length;
  }
  return slices;
}

/**
 * Content scripts live in an isolated world, so the page's
 * `window.ytInitialPlayerResponse` is not readable. The inline script that
 * assigns it is in the shared DOM, though, so parse the JSON straight out of
 * its text.
 */
function parseInlinePlayers(doc: Document): PlayerResponse[] {
  const scripts = Array.from(doc.querySelectorAll("script")).filter((script) =>
    (script.textContent ?? "").includes("ytInitialPlayerResponse"),
  );
  // Length alone collides when two videos happen to serialize to the same
  // byte count (jNQ and <video-code> do), so hash the whole script as well: an SPA
  // navigation must not reuse the previous video's cached player data.
  const signature = scripts
    .map((script) => {
      const text = script.textContent ?? "";
      let hash = 0;
      for (let index = 0; index < text.length; index += 1) {
        hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0;
      }
      return `${text.length}:${hash}`;
    })
    .join("|");
  if (inlinePlayerCache && inlinePlayerCache.document === doc && inlinePlayerCache.signature === signature) {
    return inlinePlayerCache.players;
  }
  const players: PlayerResponse[] = [];
  for (const script of scripts) {
    const text = script.textContent ?? "";
    for (const slice of jsonObjectAssignments(text, "ytInitialPlayerResponse")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(slice);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;
      const candidate = parsed as PlayerResponse;
      if ((candidate.videoDetails || candidate.microformat) && !players.includes(candidate)) {
        players.push(candidate);
      }
    }
  }
  inlinePlayerCache = { document: doc, signature, players };
  return players;
}

function windowPlayer(): PlayerResponse | null {
  if (typeof window === "undefined") return null;
  const raw = (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse;
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as PlayerResponse;
  return candidate.videoDetails || candidate.microformat ? candidate : null;
}

/**
 * Prefer the player response that belongs to the video in the watch URL.
 * YouTube updates the URL without a reload during SPA navigation, so a stale
 * global must never leak metadata from the previous video.
 */
function playerForVideo(doc: Document, videoId: string | undefined): PlayerResponse | null {
  const candidates: PlayerResponse[] = [];
  const fromWindow = windowPlayer();
  if (fromWindow) candidates.push(fromWindow);
  for (const candidate of parseInlinePlayers(doc)) {
    if (!candidates.includes(candidate)) candidates.push(candidate);
  }
  const idOf = (candidate: PlayerResponse) => stringField(candidate.videoDetails?.videoId);
  if (videoId) {
    const matched = candidates.find((candidate) => idOf(candidate) === videoId);
    if (matched) return matched;
  }
  return candidates.find((candidate) => !idOf(candidate)) ?? null;
}

function thumbnailUrls(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const urls: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const raw = (entry as PlayerThumbnail).url;
    if (typeof raw !== "string") continue;
    const url = safeHttpUrl(raw);
    if (url) urls.push(url);
  }
  return urls;
}

function playerThumbnailUrl(player: PlayerResponse | null, doc: Document): string | undefined {
  const micro = player?.microformat?.playerMicroformatRenderer;
  for (const group of [micro?.thumbnail?.thumbnails, player?.videoDetails?.thumbnail?.thumbnails]) {
    const urls = thumbnailUrls(group).filter((url) => !isYoutubeLogoPlaceholder(url));
    if (urls.length > 0) return urls[urls.length - 1];
  }
  const metaSelectors = [
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
    'meta[property="og:image:secure_url"]',
    'link[rel="image_src"]',
  ];
  for (const selector of metaSelectors) {
    const node = doc.querySelector<HTMLElement>(selector);
    const raw = node?.getAttribute("content") ?? node?.getAttribute("href") ?? "";
    const url = safeHttpUrl(raw);
    // While the watch page hydrates, og:image is the square YouTube site logo.
    // Skip it and keep looking: another meta tag may already point at the poster.
    if (url && !isYoutubeLogoPlaceholder(url)) return url;
  }
  return undefined;
}

function playerViews(player: PlayerResponse | null): number | undefined {
  // videoDetails.viewCount is absent on the Shorts player; the microformat
  // still carries the exact count as a digit string.
  for (const raw of [
    player?.videoDetails?.viewCount,
    player?.microformat?.playerMicroformatRenderer?.viewCount,
  ]) {
    if (typeof raw === "number") {
      if (Number.isFinite(raw) && raw >= 0) return Math.trunc(raw);
      continue;
    }
    if (typeof raw !== "string") continue;
    const cleaned = raw.replace(/[,\s]/g, "");
    if (!/^\d+$/.test(cleaned)) continue;
    const value = Number(cleaned);
    if (Number.isSafeInteger(value)) return value;
  }
  return undefined;
}

function dateFromVisibleLabel(label: string | null): number | null {
  if (!label) return null;
  const direct = Date.parse(label);
  if (!Number.isNaN(direct)) return direct;
  const match = label.match(/\b\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}\b/);
  if (!match) return null;
  const parsed = Date.parse(match[0]);
  return Number.isNaN(parsed) ? null : parsed;
}

function publishedAtOf(player: PlayerResponse | null, dateLabel: string | null): number | null {
  const micro = player?.microformat?.playerMicroformatRenderer;
  for (const raw of [micro?.publishDate, micro?.uploadDate]) {
    if (typeof raw !== "string") continue;
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return dateFromVisibleLabel(dateLabel);
}

function dateLabelOf(element: HTMLElement): string | null {
  const doc = element.ownerDocument;
  // Newer watch layouts render the info strings outside ytd-watch-metadata.
  const infoStrings = normalizeWhitespace(
    element.querySelector<HTMLElement>("#info-strings")?.textContent ??
      doc.querySelector<HTMLElement>("#info-strings")?.textContent ??
      "",
  );
  if (infoStrings) return infoStrings;
  const info = normalizeWhitespace(
    element.querySelector<HTMLElement>("#info")?.textContent ??
      doc.querySelector<HTMLElement>("#info")?.textContent ??
      "",
  );
  const dateMatch = info.match(/\b\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}\b/);
  return dateMatch?.[0] ?? null;
}


export { CARD_SELECTOR, ITEM_SELECTOR, outermost, surfaceOf, watchPermalink, stringField, sliceJsonObject, jsonObjectAssignments, parseInlinePlayers, windowPlayer, playerForVideo, thumbnailUrls, playerThumbnailUrl, playerViews, dateFromVisibleLabel, publishedAtOf, dateLabelOf };
export type { PlayerThumbnail, PlayerVideoDetails, PlayerMicroformat, PlayerCaptionTrack, PlayerResponse, InlinePlayerCache };
