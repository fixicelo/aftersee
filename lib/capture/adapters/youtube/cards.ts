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
import { CHANNEL_LINK_LABEL_RE, PLAYLIST_LABEL_RE } from "../../../ui-vocab";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import type { PlayerResponse } from "./player";
import { stringField } from "./player";

function cardTitle(element: HTMLElement): string {
  const node = element.querySelector<HTMLElement>("#video-title, #video-title-link, h3 a, h3, h1");
  const text = normalizeWhitespace(node?.textContent ?? node?.getAttribute("title") ?? "");
  return text;
}

const MIX_TITLE = /^mix\s*[-–—:|]\s*/i;
const PLAYLIST_LABEL = PLAYLIST_LABEL_RE;

/**
 * Search results show the same video twice: the real video card and a "Mix"
 * playlist card whose title starts with "Mix - ", whose channel is empty and
 * whose metadata says "Playlist". The Mix card is a playlist, not the video;
 * skipping it lets the real card own the canonical post id.
 */
function isMixCard(element: HTMLElement): boolean {
  if (element.matches("ytd-watch-metadata")) return false;
  if (element.matches("ytd-playlist-renderer, ytd-playlist-panel-renderer")) return true;
  if (
    element.querySelector(
      "ytd-playlist-panel-renderer, ytd-thumbnail-overlay-playlist-panel-renderer, ytd-playlist-video-renderer",
    )
  ) {
    return true;
  }
  // Mix/radio cards link into the queue (`start_radio=1`) in every UI
  // language; the "Mix -"/"Playlist" wording is only a secondary guard.
  if (element.querySelector('a[href*="start_radio=1"], a[href*="/playlist?list="]')) return true;
  if (MIX_TITLE.test(cardTitle(element))) return true;
  const labels = Array.from(
    element.querySelectorAll<HTMLElement>(
      "#metadata-line span, .inline-metadata-item, [class*='ContentMetadataViewModelMetadataText']",
    ),
  ).map((node) => normalizeWhitespace(node.textContent ?? ""));
  return (
    labels.some((text) => PLAYLIST_LABEL.test(text)) &&
    !element.querySelector("ytd-channel-name a, #channel-name a, ytd-channel-name #text, #channel-name #text")
  );
}

/**
 * Text rows of YouTube's newer lockup cards (watch-page sidebar, channel and
 * home shelves). Each row is an array of metadata spans: the channel name
 * sits alone on the first row and the next row carries views followed by the
 * age. Reading the rows by position — instead of matching words like
 * "ago"/"前" — keeps the adapter working in every UI language.
 */
function metadataRows(element: HTMLElement): string[][] {
  const rows: string[][] = [];
  for (const row of Array.from(
    element.querySelectorAll<HTMLElement>("[class*='ContentMetadataViewModelMetadataRow']"),
  )) {
    const texts = Array.from(
      row.querySelectorAll<HTMLElement>(":scope > span[class*='ContentMetadataViewModelMetadataText']"),
    )
      .map((node) => normalizeWhitespace(node.textContent ?? ""))
      .filter(Boolean);
    if (texts.length > 0) rows.push(texts);
  }
  return rows;
}

/**
 * Views from the structural metadata row (the row that carries [views, age]).
 * The number is formatted for the page locale, so only unambiguous shapes are
 * read: grouped integers (1,389 / 1.389 / 1 389), plain digits, and compact
 * forms with the suffixes parseCompactCount already understands. Anything
 * else (e.g. a locale word like "Mio.") is left undefined rather than guessed.
 */
function compactCountText(raw: string): number | undefined {
  const text = normalizeWhitespace(raw);
  if (/^\d{1,3}(?:[.,\s\u00a0\u202f]\d{3})+$/.test(text)) {
    const value = Number(text.replace(/\D/g, ""));
    if (Number.isFinite(value)) return value;
  }
  if (/^\d+$/.test(text)) {
    const value = Number(text);
    if (Number.isSafeInteger(value)) return value;
  }
  if (/^\d+(?:[.,]\d+)?\s*(?:[KkMmBb]|千|萬|万|億|亿)$/.test(text)) {
    return parseCompactCount(text);
  }
  return undefined;
}

function lockupViews(element: HTMLElement): number | undefined {
  for (const row of metadataRows(element)) {
    if (row.length < 2) continue;
    // The views span sits immediately before the age at the end of the row,
    // even when creator names precede it (collaboration cards).
    const value = compactCountText(row[row.length - 2] ?? "");
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Classic result cards (search and home cards) keep their metadata line as
 * `[channel?, views, age]`: the views span sits immediately before the age.
 * Reading it by position needs no UI word; a value with extra wording (for
 * example "12K views" with extra wording) is rejected by the shape gate rather
 * than mis-read.
 */
function metadataLineViews(element: HTMLElement): number | undefined {
  const spans = Array.from(element.querySelectorAll<HTMLElement>("#metadata-line span"))
    .map((node) => normalizeWhitespace(node.textContent ?? ""))
    .filter(Boolean);
  if (spans.length < 2) return undefined;
  return compactCountText(spans[spans.length - 2]!);
}

/** New lockup cards on the watch page expose the channel only as an aria label
 *  (localized) or as the lone text of the first metadata row (structural). */
function lockupAuthor(element: HTMLElement): Author | null {
  const rows = metadataRows(element);
  const first = rows[0];
  if (rows.length >= 2 && first && first.length === 1 && first[0]!.length <= 80) {
    const name = first[0]!;
    const handle = /^@(.+)$/.exec(name)?.[1];
    return handle ? { name, handle, url: `https://www.youtube.com/@${handle}` } : { name };
  }
  // Collaboration cards list several creators in the first metadata row
  // before the view count and age: [name, name…, views, age]. The avatar
  // stack marks the card structurally, so the leading non-count texts are
  // the creator line (joined as the page renders it, e.g. "A和B").
  if (rows.length >= 1 && first && first.length >= 2 && element.querySelector("yt-avatar-stack-view-model")) {
    const names: string[] = [];
    for (const part of first) {
      if (compactCountText(part) !== undefined) break;
      names.push(part);
    }
    if (names.length > 0) {
      const name = names.join("");
      if (name.length <= 80) return { name };
    }
  }
  // Channel links carry the @handle in the URL, which is the same in every
  // UI language. pickAuthor rejects a name that is only "@handle", so read
  // the handle back from the href structurally.
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const href = anchor.getAttribute("href") ?? "";
    if (!href.startsWith("/@")) continue;
    const raw = /^\/@([^/?#]+)/.exec(href)?.[1];
    if (!raw) continue;
    let handle = raw;
    try {
      handle = decodeURIComponent(raw);
    } catch {
      // keep the raw href segment
    }
    if (handle) return { name: `@${handle}`, handle, url: `https://www.youtube.com/@${handle}` };
  }
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[aria-label]"))) {
    const label = normalizeWhitespace(node.getAttribute("aria-label") ?? "");
    // A channel aria label ends in "@handle" in every locale
    // ("Go to channel @x", "前往頻道：@x", "Zum Kanal @x").
    const at = /(?:^|[\s:：])@([^\s@]+)\s*$/.exec(label);
    if (at?.[1]) {
      const handle = at[1].replace(/[.,;。，；]+$/, "");
      if (handle) return { name: `@${handle}`, handle, url: `https://www.youtube.com/@${handle}` };
    }
    const match = CHANNEL_LINK_LABEL_RE.exec(label);
    if (match?.[1]) {
      const name = match[1].trim();
      const handle = name.startsWith("@") ? name.slice(1) : undefined;
      // The Shorts aria label names the channel as "@handle"; recover the
      // profile url/handle that the card otherwise never links to.
      return handle ? { name, handle, url: `https://www.youtube.com/@${handle}` } : { name };
    }
  }
  return null;
}

/** A channel's own video grid hides the channel name; the page header owns it. */
function pageChannelAuthor(): Author | null {
  const path = location.pathname;
  const match = path.match(/^\/(?:@([^/]+)|channel\/([^/]+)|c\/([^/]+)|user\/([^/]+))/);
  const handle = match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[4];
  if (!handle || !match) return null;
  const header = document.querySelector<HTMLElement>("yt-page-header-renderer #text, ytd-channel-name#channel-name a");
  const name = normalizeWhitespace(header?.textContent ?? "") || handle;
  const channelId = match[2]?.match(/^(UC[A-Za-z0-9_-]{10,})$/)?.[1];
  return {
    name,
    handle,
    url: `https://www.youtube.com/${match[1] ? `@${handle}` : `channel/${handle}`}`,
    id: channelId,
  };
}

/** Cards link their channel as /channel/UC… even when the visible href is a
 *  @handle; the watch page header always carries the channel id. */
function channelIdOf(element: HTMLElement): string | undefined {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/channel/"]'))) {
    const id = authorIdFromHref("youtube", anchor.href);
    if (id) return id;
    // Channel links often point at a tab (/channel/UC…/videos); the id is
    // still the channel's.
    const match = (anchor.getAttribute("href") ?? "").match(/\/channel\/(UC[A-Za-z0-9_-]{10,})/);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

const YOUTUBE_TAB_LABELS = new Set([
  "home",
  "videos",
  "shorts",
  "live",
  "streams",
  "playlists",
  "podcasts",
  "releases",
  "about",
  "community",
  "featured",
  "store",
  "posts",
  "channels",
  "search",
  "more",
]);

/** Channel URLs sometimes link to a tab (/videos); the channel identity is the root. */
function channelRootFromUrl(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw, "https://www.youtube.com");
  } catch {
    return undefined;
  }
  if (!/(?:^|\.)youtube\.com$/i.test(url.hostname)) return undefined;
  const match = /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/.*)?$/.exec(url.pathname);
  return match?.[1] ? `https://www.youtube.com/${match[1]}` : undefined;
}

/** The tab segment of a channel URL ("videos" in /channel/UC…/videos), if any. */
function channelTabLabelFromUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const path = new URL(raw, "https://www.youtube.com").pathname;
    const match = /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/([^/]+)\/?$/.exec(path);
    const label = match?.[1]?.toLowerCase() ?? null;
    return label && YOUTUBE_TAB_LABELS.has(label) ? label : null;
  } catch {
    return null;
  }
}

function withChannelId(author: Author, element: HTMLElement, fallbackChannelId?: string): Author {
  const channelId =
    // The owner's own /channel/UC… link wins (a multi-channel video may show a
    // different channel tab than the player's VEVO channelId). When the owner
    // is only a /@handle, the player's videoDetails.channelId comes next: the
    // page chrome also links topic channels (e.g. /channel/UC-9-… for "Music"
    // in a description) which must not win over the video's own channel.
    author.id ??
    fallbackChannelId ??
    channelIdOf(element) ??
    (author.handle?.startsWith("UC") ? author.handle : undefined);
  return channelId ? { ...author, id: channelId } : author;
}

function withPlayerAuthor(author: Author, player: PlayerResponse | null): Author {
  if (!player) return author;
  const details = player.videoDetails;
  const micro = player.microformat?.playerMicroformatRenderer;
  const ownerName = stringField(micro?.ownerChannelName) ?? stringField(details?.author);
  const ownerProfile = safeHttpUrl(stringField(micro?.ownerProfileUrl) ?? "");
  const channelId = stringField(details?.channelId);
  const next: Author = { ...author };
  const domUrl = channelRootFromUrl(next.url);
  if (domUrl) next.url = domUrl;
  else delete next.url;
  // The player describes the video's own channel; the page chrome around a
  // multi-channel ("… and …") video links a channel tab whose visible label
  // can be "Videos". The player's channel name is authoritative on watch pages.
  if (ownerName) next.name = ownerName;
  if (!next.url) {
    const profile = channelRootFromUrl(ownerProfile);
    if (profile) next.url = profile;
    else if (channelId) next.url = `https://www.youtube.com/channel/${channelId}`;
  }
  if (!next.id && channelId) next.id = channelId;
  if (!next.handle) {
    for (const raw of [next.url, ownerProfile]) {
      if (!raw) continue;
      try {
        const match = new URL(raw).pathname.match(/^\/@(.+)$/);
        if (match?.[1]) {
          next.handle = decodeURIComponent(match[1]);
          break;
        }
      } catch {
        // Ignore an unparsable profile URL; the remaining fields still apply.
      }
    }
  }
  return next;
}


export { cardTitle, MIX_TITLE, PLAYLIST_LABEL, isMixCard, metadataRows, lockupViews, metadataLineViews, lockupAuthor, pageChannelAuthor, channelIdOf, YOUTUBE_TAB_LABELS, channelRootFromUrl, channelTabLabelFromUrl, withChannelId, withPlayerAuthor };
