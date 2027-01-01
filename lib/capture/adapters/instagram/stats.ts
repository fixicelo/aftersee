import {
  DEFAULT_STAT_RULES,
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
import { currentPostRef, igCommentRowRoots, igProfileHandle, insideComment, insideCommentMedia, owns, parseIgAnchor } from "./author";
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

function igPlayerCount(node: ParentNode): number {
  const videos = node.querySelectorAll("video").length;
  if (videos > 0) return videos;
  return node.querySelectorAll('[aria-label="Video player"]').length;
}

function reelWatchContainer(root: ParentNode): HTMLElement | null {
  const players = Array.from(
    root.querySelectorAll<HTMLElement>('video, [aria-label="Video player"]'),
  );
  if (players.length === 0) return null;
  const first = players[0]!;
  const authorsOf = (node: Element): Set<string> => {
    const handles = new Set<string>();
    for (const anchor of Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      const profile = igProfileHandle(anchor);
      if (profile && /^\/reels?\/?$/i.test(new URL(profile.href).pathname.replace(/^\/[^/]+/, ""))) {
        handles.add(profile.handle.toLowerCase());
      }
    }
    return handles;
  };
  const playersIn = (node: Element): number => igPlayerCount(node);
  const currentCode = currentPostRef()?.code ?? null;
  const hasOtherPost = (node: Element): boolean => {
    for (const anchor of Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      const info = parseIgAnchor(anchor);
      if (info && currentCode && info.code !== currentCode) return true;
    }
    return false;
  };
  let node: HTMLElement = first;
  for (let depth = 0; depth < 24; depth++) {
    const parent = node.parentElement;
    if (!parent || parent === root || !root.contains(parent)) break;
    if (playersIn(parent) > 1) break;
    if (authorsOf(parent).size > 1) break;
    if (hasOtherPost(parent)) break;
    node = parent;
  }
  return node;
}

type IgActionField = "reactions" | "comments" | "reposts" | "shares";

/** The action-row labels Instagram renders for this card (Like, Comment, …). */
const ACTION_LABELS: Array<{ field: IgActionField; regex: RegExp }> = [
  {
    field: "reactions",
    regex: /^(?:like|unlike|liked|likes|讚|赞|喜歡|喜欢|いいね)(?:$|[\s,，。:：])/i,
  },
  { field: "comments", regex: /^(?:comment|comments|留言|評論|评论|コメント)(?:$|[\s,，。:：])/i },
  { field: "reposts", regex: /^(?:repost|reposts|reposted|轉發|转发|轉貼|转贴|リポスト)(?:$|[\s,，。:：])/i },
  { field: "shares", regex: /^(?:share|shares|分享|シェア)(?:$|[\s,，。:：])/i },
];

/**
 * The action buttons are icon-only and their accessible names are localized.
 * Instagram's icons use fixed SVG geometry, so the outline identifies
 * Like / Comment / Repost / Share independently of the UI language. The
 * visible-name regexes above stay as a fallback for icon variants.
 */
const IG_ACTION_ICON_PATHS: Array<{ field: IgActionField; path: RegExp }> = [
  { field: "reactions", path: /^M16\.792\s+3\.904/ },
  { field: "comments", path: /^M20\.656\s+17\.008/ },
  { field: "reposts", path: /^M19\.998\s+9\.497/ },
  { field: "shares", path: /^M13\.973\s+20\.046/ },
];

function igActionIconField(node: Element): IgActionField | null {
  const svg = node.closest("svg");
  if (!svg) return null;
  for (const path of Array.from(svg.querySelectorAll("path"))) {
    const d = (path.getAttribute("d") ?? "").trim();
    for (const { field, path: shape } of IG_ACTION_ICON_PATHS) {
      if (shape.test(d)) return field;
    }
  }
  return null;
}

const BARE_COUNT = /^[0-9][0-9.,]*\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?$/;
const COUNT_TOKEN = "([0-9][0-9,]*(?:\\.[0-9]+)?\\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?)";
/** Instagram-specific word orders/aliases, then the shared multilingual rules. */
const LABELED_PATTERNS: Array<{ field: StatField; regex: RegExp }> = [
  {
    field: "reactions",
    regex: new RegExp(
      `(?:^|[^0-9A-Za-z])${COUNT_TOKEN}\\s*(?:likes?|次赞|次讚|個讚)(?![A-Za-z])`,
      "i",
    ),
  },
  {
    field: "comments",
    regex: new RegExp(
      `(?:^|[^0-9A-Za-z])${COUNT_TOKEN}\\s*(?:comments?|留言|評論|评论)(?![A-Za-z])`,
      "i",
    ),
  },
  {
    field: "reposts",
    regex: new RegExp(
      `(?:^|[^0-9A-Za-z])${COUNT_TOKEN}\\s*(?:reposts?|轉發|转发|轉貼|转贴|リポスト)(?![A-Za-z])`,
      "i",
    ),
  },
  {
    field: "shares",
    regex: new RegExp(
      `(?:^|[^0-9A-Za-z])${COUNT_TOKEN}\\s*(?:shares?|分享|シェア)(?![A-Za-z])`,
      "i",
    ),
  },
  {
    field: "views",
    regex: new RegExp(
      `(?:^|[^0-9A-Za-z])${COUNT_TOKEN}\\s*(?:views?|觀看|观看|播放|閲覧)(?![A-Za-z])`,
      "i",
    ),
  },
  ...DEFAULT_STAT_RULES.map(({ field, label }) => ({
    field,
    regex: new RegExp(
      `(?:^|[^0-9A-Za-z])${COUNT_TOKEN}\\s*(?:${label.source})(?![\\p{L}])`,
      label.flags.includes("u") ? label.flags : `${label.flags}u`,
    ),
  })),
];
const OTHERS_COUNT = new RegExp(`^${COUNT_TOKEN}\\s*others?$`, "i");

function actionFieldOf(raw: string): IgActionField | null {
  const label = normalizeWhitespace(raw);
  if (!label || label.length > 80) return null;
  if (/^Liked?\s+by\b/i.test(label)) return null;
  if (/\band\s+\d[\d.,]*\s+others?\b/i.test(label)) return null;
  for (const { field, regex } of ACTION_LABELS) {
    if (regex.test(label)) return field;
  }
  for (const { field, label: rule } of DEFAULT_STAT_RULES) {
    if (field !== "reactions" && field !== "comments" && field !== "reposts" && field !== "shares") continue;
    const match = new RegExp(
      `^(?:${rule.source})(?:$|[\\s,，。:：])`,
      rule.flags.includes("u") ? rule.flags : `${rule.flags}u`,
    );
    if (match.test(label)) return field;
  }
  return null;
}

function actionLabelNodes(element: HTMLElement): Array<{ node: Element; field: IgActionField }> {
  const labels: Array<{ node: Element; field: IgActionField }> = [];
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("[aria-label], [title], title"),
  )) {
    if (!owns(element, node)) continue;
    if (node.closest("h1, nav")) continue;
    if (node.closest('a[href*="/liked_by"]')) continue;
    // The icon outline is geometry and cannot be translated: when this node
    // has both, it outranks the localized accessible name.
    let field: IgActionField | null = igActionIconField(node);
    if (!field) {
      if (node.tagName === "TITLE") {
        field = actionFieldOf(node.textContent ?? "");
      } else {
        for (const raw of [node.getAttribute("aria-label") ?? "", node.getAttribute("title") ?? ""]) {
          if (!raw) continue;
          field = actionFieldOf(raw);
          if (field) break;
        }
      }
    }
    if (field) labels.push({ node, field });
  }
  return labels;
}

/**
 * Some authors hide zero counters: a post can show only Like+Share, or
 * Like+Comment. Read each bare number against the label that precedes it
 * instead of assuming Instagram always prints four counters in a fixed order;
 * otherwise a missing comment count shifts shares into reactions/reposts.
 * Several label ancestors are candidates (icon-only wrapper, row, section);
 * the row with the most distinct action labels and a visible number wins.
 */
const ACTION_ROW_MAX_TEXT = 5000;
const ACTION_SKIP_SELECTOR =
  "h1, header, time, script, style, noscript, textarea, input, select, ul, li";

function skipActionSubtree(node: Element): boolean {
  if (node.matches(ACTION_SKIP_SELECTOR)) return true;
  // Counters can live in dir="auto" spans (notably the reel player). Allow a
  // bare-number leaf through, but skip dir="auto" wrappers (caption text).
  if (node.matches('[dir="auto"]')) {
    const text = normalizeWhitespace(node.textContent || "");
    // Counters are <span dir="auto"><span>9,<count></span></span>; allow the
    // wrapper when its whole text is a bare count, skip caption blocks.
    if (!BARE_COUNT.test(text)) return true;
  }
  if (node.matches('a[href*="/liked_by"]')) return true;
  if (node.querySelector('a[href*="/liked_by"]')) return true;
  const text = normalizeWhitespace(node.textContent || "");
  if (/^Liked by\b/i.test(text)) return true;
  if (/^[^\n]{1,80}\s+and\s+\d[\d.,]*\s+others?$/i.test(text)) return true;
  return false;
}

function containerHasBareNumber(root: HTMLElement): boolean {
  for (const node of Array.from(root.querySelectorAll<HTMLElement>("span, a, div, p, strong, b"))) {
    if (node.children.length > 0) continue;
    if (node.closest("h1, header, time")) continue;
    if (BARE_COUNT.test(normalizeWhitespace(node.textContent || ""))) return true;
  }
  return false;
}

function readActionRow(root: HTMLElement): PostStats {
  const stats: PostStats = {};
  let current: IgActionField | null = null;
  const walk = (node: Element) => {
    if (node !== root && skipActionSubtree(node)) return;
    // Geometry outranks the accessible name: a localized/misleading word
    // cannot re-label the icon whose outline says which action it is.
    let labelField: IgActionField | null = igActionIconField(node);
    if (!labelField) {
      if (node.tagName === "TITLE") {
        labelField = actionFieldOf(node.textContent ?? "");
      } else {
        for (const raw of [node.getAttribute("aria-label") ?? "", node.getAttribute("title") ?? ""]) {
          if (!raw) continue;
          labelField = actionFieldOf(raw);
          if (labelField) break;
        }
      }
    }
    if (labelField) current = labelField;
    if (node.children.length === 0) {
      const raw = normalizeWhitespace(node.textContent || "");
      if (!labelField && node.tagName !== "TITLE") {
        const textField = actionFieldOf(raw);
        if (textField) current = textField;
      }
      if (current && BARE_COUNT.test(raw)) {
        const value = parseCompactCount(raw);
        if (value !== undefined && value >= 0 && stats[current] === undefined) {
          stats[current] = value;
        }
      }
      return;
    }
    for (const child of Array.from(node.children)) walk(child);
  };
  walk(root);
  return stats;
}

function actionRowStats(element: HTMLElement): PostStats {
  const labels = actionLabelNodes(element);
  if (labels.length === 0) return {};
  const ancestors = new Map<HTMLElement, Set<IgActionField>>();
  for (const { node, field } of labels) {
    let current: HTMLElement | null = node.parentElement;
    while (current) {
      const fields = ancestors.get(current) ?? new Set<IgActionField>();
      fields.add(field);
      ancestors.set(current, fields);
      if (current === element) break;
      current = current.parentElement;
    }
  }
  let best: { container: HTMLElement; fields: number; hasNumber: boolean; length: number } | null =
    null;
  for (const [container, fields] of ancestors) {
    if (!owns(element, container)) continue;
    const text = normalizeWhitespace(container.textContent || "");
    if (text.length > ACTION_ROW_MAX_TEXT) continue;
    const candidate = {
      container,
      fields: fields.size,
      hasNumber: containerHasBareNumber(container),
      length: text.length,
    };
    if (
      !best ||
      candidate.fields > best.fields ||
      (candidate.fields === best.fields && candidate.hasNumber && !best.hasNumber) ||
      (candidate.fields === best.fields &&
        candidate.hasNumber === best.hasNumber &&
        candidate.length < best.length)
    ) {
      best = candidate;
    }
  }
  return best ? readActionRow(best.container) : {};
}

/**
 * Read counts that carry a word: "1,234 likes", "1.2K others", "65 讚".
 * Instagram may split the number and the word across sibling spans, so scan
 * each node's flattened text (and aria-label/title) rather than requiring one
 * exact leaf span; the node may also be a larger wrapper holding the label.
 */
function labeledStats(element: HTMLElement): PostStats {
  const stats: PostStats = {};
  const consider = (raw: string, attrsOnly: boolean) => {
    const text = normalizeWhitespace(raw);
    if (!text || text.length > 300) return;
    // Social proof ("Liked by X and 191 others") and collab bylines ("X and
    // 2 others") are not reaction counts. An alternate "1.2K others" aria-label
    // on the post's own liked_by link still counts.
    if (/Liked by\b/i.test(text)) return;
    if (/\band\s+\d[\d.,]*\s*others?\b/i.test(text)) return;
    for (const { field, regex } of LABELED_PATTERNS) {
      if (stats[field] !== undefined) continue;
      const match = regex.exec(text);
      if (!match) continue;
      const value = parseCompactCount(match[1]);
      if (value !== undefined && value >= 0) stats[field] = value;
    }
    if (attrsOnly && stats.reactions === undefined) {
      const others = OTHERS_COUNT.exec(text);
      if (others) {
        const value = parseCompactCount(others[1]);
        if (value !== undefined && value >= 0) stats.reactions = value;
      }
    }
  };
  const nodes = [element, ...Array.from(element.querySelectorAll<HTMLElement>("*"))];
  for (const node of nodes) {
    if (node !== element && !owns(element, node)) continue;
    if (node.closest("nav")) continue;
    if (node.closest('a[href*="/liked_by"]')) continue;
    if (insideComment(node)) continue;
    if (!node.closest("h1") && !node.closest('[dir="auto"]')) {
      consider(node.getAttribute("aria-label") ?? "", true);
      consider(node.getAttribute("title") ?? "", true);
    }
    // Flattened text like "1,234 likes": only short non-caption, non-comment
    // blocks. Never run this on a whole action row: "Like21Comment" would
    // otherwise parse the like count as the comment count.
    const text = normalizeWhitespace(node.innerText || node.textContent || "");
    if (text.length > 0 && text.length <= 80) {
      if (node.closest("h1") || node.closest('[dir="auto"]') || node.closest("header, nav")) {
        continue;
      }
      if (/\bReply\b|See translation|Liked by\b/i.test(text)) continue;
      consider(text, false);
    }
  }
  return stats;
}

/**
 * Instagram streams its video through `blob:` URLs, so a card that only has a
 * player ("Video player" aria-label / a <video> element) still has to be
 * recorded as a video post, even when no poster could be saved.
 */
function igHasVideo(element: HTMLElement): boolean {
  return Array.from(element.querySelectorAll('video, [aria-label="Video player"]')).some((node) =>
    owns(element, node),
  );
}

/** Image URLs rendered inside the video player are this video's poster, not a slide. */
function igVideoPosters(element: HTMLElement): Set<string> {
  const urls = new Set<string>();
  for (const image of Array.from(element.querySelectorAll<HTMLImageElement>('[aria-label="Video player"] img'))) {
    if (!owns(element, image)) continue;
    const raw = image.getAttribute("src") || image.currentSrc || "";
    if (!raw) continue;
    try {
      urls.add(new URL(raw, location.href).href);
    } catch {
      // Not a URL: ignore.
    }
  }
  return urls;
}

/**
 * A video-only post page can expose its cover as `og:image`. Trust it only on
 * the post's own page (`ownCode` is the post in the URL) and only when the
 * card itself yielded no durable media: a feed card must never borrow the
 * page-level og:image.
 */
function igOwnPostVideoPoster(element: HTMLElement, ownCode: string | null | undefined): MediaRef | null {
  const current = currentPostRef();
  if (!current || !ownCode || current.code !== ownCode) return null;
  const meta = element.ownerDocument.querySelector<HTMLMetaElement>(
    'meta[property="og:image"], meta[name="og:image"]',
  );
  const raw = (meta?.getAttribute("content") ?? "").trim();
  if (!raw || /^(?:data|blob):/i.test(raw)) return null;
  try {
    const url = new URL(raw, location.href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    return { url: url.href, kind: "poster" };
  } catch {
    return null;
  }
}

/**
 * A poster and a slide can be the same image with freshly re-signed query
 * parameters (`_nc_gid`, `_nc_ss`, `oh`). Their pathname is the stable
 * identity, so collapse them and keep the poster role rather than the slide
 * role: otherwise the gallery shows the same photo twice.
 */
function preferIgPoster(media: MediaRef[]): MediaRef[] {
  const byKey = new Map<string, MediaRef>();
  for (const item of media) {
    const key = mediaDedupeKey(item.url);
    const previous = byKey.get(key);
    if (!previous || (previous.kind === "image" && item.kind === "poster")) byKey.set(key, item);
  }
  return Array.from(byKey.values());
}

/** Join a known poster to existing media without adding a re-signed duplicate. */
function withIgPoster(media: MediaRef[], poster: MediaRef): MediaRef[] {
  if (media.some((item) => item.kind === "poster")) return media;
  const key = mediaDedupeKey(poster.url);
  let matched = false;
  const next = media.map((item) => {
    if (mediaDedupeKey(item.url) !== key) return item;
    matched = true;
    return {
      ...item,
      kind: "poster" as const,
      width: item.width ?? poster.width,
      height: item.height ?? poster.height,
    };
  });
  return matched ? next : [poster, ...media];
}

/**
 * Instagram's feed autoplay replaces the in-player thumbnail with a <video>
 * whose src is a `blob:` URL and keeps no poster attribute. Swing by the time
 * the engine's dwell timer fires, the only <img> left can be the author's
 * avatar: an unlinked sponsored video would then extract no media and the
 * unlinked-ad guard drops the whole row. Remember the transient thumbnail per
 * article element while it is still in the DOM. It is only consulted for
 * unlinked cards (ownCode === null), so linked posts keep their existing
 * poster rules, including requiring a durable own-page poster.
 */
const igTransientVideoPosters = new WeakMap<HTMLElement, MediaRef>();

function igRememberVideoPoster(element: HTMLElement): void {
  if (igTransientVideoPosters.has(element) || !igHasVideo(element)) return;
  const posters = igVideoPosters(element);
  if (posters.size === 0) return;
  const posterKeys = new Set(Array.from(posters, (url) => mediaDedupeKey(url)));
  // Run the candidates through the shared extractor so avatars, icons and
  // comment attachments are rejected by exactly the same heuristics as the
  // real extraction, then require the image to be inside the video player.
  const commentRoots = igCommentRowRoots(element, null);
  const refs = extractMediaScoped(element, {
    limit: 24,
    filterElement: (node) => !insideCommentMedia(node, commentRoots),
  });
  const candidate = refs.find(
    (item) => item.kind === "image" && posterKeys.has(mediaDedupeKey(item.url)),
  );
  if (candidate) igTransientVideoPosters.set(element, { ...candidate, kind: "poster" });
}

function igOwnMedia(
  element: HTMLElement,
  ownCode: string | null | undefined,
  hasVideo = false,
): MediaRef[] {
  // Comment and reply images (including attachments without a post anchor)
  // belong to the comment thread, never to the post's media. Compute the
  // comment row roots (and, with nested replies, the thread region) once per
  // card: `insideComment`'s single-link test cannot see a reply once the
  // parent's row carries several comment links.
  const commentRoots = igCommentRowRoots(element, ownCode);
  const isPostMedia = (node: Element): boolean => !insideCommentMedia(node, commentRoots);
  let refs: MediaRef[];
  if (!ownCode) {
    refs = extractMediaScoped(element, { limit: 24, filterElement: isPostMedia });
  } else {
    const allowed = (node: Element): boolean => {
      if (!isPostMedia(node)) return false;
      const anchor = node.closest("a[href]");
      if (!anchor) return true;
      const info = parseIgAnchor(anchor as HTMLAnchorElement);
      // A "More posts from …" / "Suggested" tile links to a different post:
      // its thumbnail belongs to that other post, never to this record.
      return !info || info.code === ownCode;
    };
    refs = extractMediaScoped(element, { limit: 24, filterElement: allowed });
  }
  if (!hasVideo) return refs;
  const posters = igVideoPosters(element);
  if (posters.size > 0) {
    const posterKeys = new Set(Array.from(posters, (url) => mediaDedupeKey(url)));
    refs = refs.map((item) =>
      item.kind === "image" && posterKeys.has(mediaDedupeKey(item.url))
        ? { ...item, kind: "poster" }
        : item,
    );
  }
  if (!refs.some((item) => item.kind === "poster")) {
    // A sponsored feed card with no own permalink has no detail page to fetch
    // a cover from, so reuse a thumbnail seen during an earlier scan.
    const remembered = ownCode ? null : igTransientVideoPosters.get(element);
    const fallback = remembered ?? igOwnPostVideoPoster(element, ownCode);
    if (fallback) refs = withIgPoster(refs, fallback);
  }
  return preferIgPoster(refs);
}

function statsOf(element: HTMLElement): PostStats | undefined {
  // Instagram's action icons + adjacent counters are authoritative. Generic
  // "N views"/"N comments" matching is not safe here: usernames like
  // "example.user" and text such as "and <N> others" look like counts, and the
  // visible-text fallback also matches "21Comment" inside one flattened row.
  const stats: PostStats = { ...actionRowStats(element) };
  const labeled = labeledStats(element);
  for (const field of ["reactions", "comments", "reposts", "shares", "views"] as const) {
    if (stats[field] === undefined && labeled[field] !== undefined) stats[field] = labeled[field];
  }
  // Missing counters stay undefined: the detail view can omit shares (or
  // comments) and the engine then keeps the value captured from the feed.
  return Object.keys(stats).length > 0 ? stats : undefined;
}


export { igPlayerCount, reelWatchContainer, ACTION_LABELS, IG_ACTION_ICON_PATHS, igActionIconField, BARE_COUNT, COUNT_TOKEN, LABELED_PATTERNS, OTHERS_COUNT, actionFieldOf, actionLabelNodes, ACTION_ROW_MAX_TEXT, ACTION_SKIP_SELECTOR, skipActionSubtree, containerHasBareNumber, readActionRow, actionRowStats, labeledStats, igHasVideo, igVideoPosters, igOwnPostVideoPoster, preferIgPoster, withIgPoster, igTransientVideoPosters, igRememberVideoPoster, igOwnMedia, statsOf };
export type { IgActionField };
