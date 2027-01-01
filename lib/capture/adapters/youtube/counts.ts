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
import type { PlayerResponse } from "./player";

const DESCRIPTION_LIMIT = 8_000;

/** Compact / wordy units YouTube uses in like, subscriber and view labels. */
const COUNT_UNIT_FACTORS: Record<string, number> = {
  k: 1_000,
  thousand: 1_000,
  thousands: 1_000,
  tausend: 1_000,
  duizend: 1_000,
  mille: 1_000,
  mil: 1_000,
  千: 1_000,
  m: 1_000_000,
  million: 1_000_000,
  millions: 1_000_000,
  millionen: 1_000_000,
  miljoen: 1_000_000,
  milioni: 1_000_000,
  millón: 1_000_000,
  millones: 1_000_000,
  milhão: 1_000_000,
  milhões: 1_000_000,
  milion: 1_000_000,
  mln: 1_000_000,
  mio: 1_000_000,
  b: 1_000_000_000,
  billion: 1_000_000_000,
  billions: 1_000_000_000,
  milliarden: 1_000_000_000,
  milliard: 1_000_000_000,
  miljard: 1_000_000_000,
  miliardi: 1_000_000_000,
  bilhão: 1_000_000_000,
  bilhões: 1_000_000_000,
  bn: 1_000_000_000,
  mrd: 1_000_000_000,
  "mil millones": 1_000_000_000,
  t: 1_000_000_000_000,
  trillion: 1_000_000_000_000,
  trillions: 1_000_000_000_000,
  w: 10_000,
  萬: 10_000,
  万: 10_000,
  만: 10_000,
  億: 100_000_000,
  亿: 100_000_000,
  억: 100_000_000,
};

// Longer alternatives first, and a Latin unit must end at a word boundary so
// "<D Mon>" never reads as "10M".
const COUNT_UNIT_PATTERN =
  "(?:(mil millones|trillions|trillion|billions|billion|thousands|thousand|millions|millionen|million|milliarden|milliard|miljard|miliardi|milioni|millones|millón|milhões|milhão|milion|tausend|duizend|mille|mln|mio|mrd|bn|mil|k|m|b|w|t)(?![A-Za-z])|(千|萬|万|億|亿|만|억))";
const DISPLAY_COUNT_RE = new RegExp(
  `(\\d+(?:[.,\\u00a0\\u202f\\u2009 '’]\\d+)*)\\s*${COUNT_UNIT_PATTERN}?`,
  "i",
);

function parseGroupedNumber(raw: string): number | undefined {
  let text = raw.replace(/[\s\u00a0\u202f\u2009'’]/g, "");
  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) text = text.replace(/\./g, "").replace(/,/g, ".");
    else text = text.replace(/,/g, "");
  } else if (lastComma >= 0) {
    const groups = text.split(",");
    const last = groups[groups.length - 1]!;
    text = groups.length > 2 || last.length === 3 ? groups.join("") : groups.join(".");
  } else if (lastDot >= 0) {
    const groups = text.split(".");
    const last = groups[groups.length - 1]!;
    if (groups.length > 2 || last.length === 3) text = groups.join("");
  }
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Read a count from a label such as "<count> likes", "<count> likes",
 * "<count>位訂閱者" or "<count> 則留言". Returns undefined when no numeral is
 * shown at all (so a bare "Like" never turns into 0).
 */
function parseDisplayedCount(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const text = raw.replace(/[\u00a0\u202f\u2009]/g, " ").trim();
  const match = DISPLAY_COUNT_RE.exec(text);
  if (!match) return undefined;
  const numeric = parseGroupedNumber(match[1]!);
  if (numeric === undefined) return undefined;
  const unit = (match[2] ?? match[3] ?? "").toLowerCase().replace(/\s+/g, " ");
  const factor = unit ? (COUNT_UNIT_FACTORS[unit] ?? 1) : 1;
  const value = Math.round(numeric * factor);
  return Number.isFinite(value) && Number.isSafeInteger(value) ? value : undefined;
}

const LIKE_CONTROL_SELECTORS = [
  "#segmented-like-button button",
  "ytd-segmented-like-dislike-button-renderer like-button-view-model button",
  "like-button-view-model button",
  "#like-button button",
  "ytd-toggle-button-renderer#like-button button",
  "#segmented-like-button",
  "like-button-view-model",
  "#like-button",
  "ytd-toggle-button-renderer#like-button",
];

const LIKE_LABEL_RE =
  /\blike(?:s|d)?\b|liked|喜歡|喜欢|讚|赞|いいね|高評価|좋아|me gusta|gefällt mir|j'aime|mi piace|curtir|gostei|нравится|polub|vind ik leuk|leuke|thích|suka|أعجبني|אהבתי/i;
const DISLIKE_LABEL_RE =
  /dislike|disliked|don'?t like|do not like|不喜歡|不喜欢|倒讚|倒赞|不讚|不赞|低評価|싫어|no me gusta|gefällt mir nicht|je n'aime pas|non mi piace|não curti|não gostei|не нравится|nie lubię|niet leuk|không thích|tidak suka|لا يعجبني|לא אהבתי/i;

function controlTexts(control: HTMLElement): string[] {
  return [control.getAttribute("aria-label"), control.getAttribute("title"), control.textContent ?? ""]
    .map((value) => normalizeWhitespace(value ?? ""))
    .filter((value) => value.length > 0);
}

function likeControl(element: HTMLElement): HTMLElement | null {
  for (const selector of LIKE_CONTROL_SELECTORS) {
    const control = element.querySelector<HTMLElement>(selector);
    if (control) return control;
  }
  for (const candidate of Array.from(element.querySelectorAll<HTMLElement>("button, [role='button']"))) {
    const text = controlTexts(candidate).join(" ");
    if (!text || DISLIKE_LABEL_RE.test(text)) continue;
    if (LIKE_LABEL_RE.test(text)) return candidate;
  }
  return null;
}

function playerLikeCount(player: PlayerResponse | null): number | undefined {
  const raw = player?.microformat?.playerMicroformatRenderer?.likeCount;
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const value = Number(raw.trim());
    return Number.isSafeInteger(value) ? value : undefined;
  }
  return undefined;
}

/**
 * reactions come from the watch page's like button only. The player's exact
 * `likeCount` refines a rounded on-screen label ("1.8M likes"), never
 * substitutes for a button that shows no number at all.
 */
function watchReactions(element: HTMLElement, player: PlayerResponse | null): number | undefined {
  const control = likeControl(element);
  if (!control) return undefined;
  for (const text of controlTexts(control)) {
    const displayed = parseDisplayedCount(text);
    if (displayed === undefined) continue;
    return playerLikeCount(player) ?? displayed;
  }
  return undefined;
}

const WATCH_VIEW_COUNT_SELECTORS = [
  // Current watch metadata: the aria-label carries the localized sentence and
  // exact number. Its text nodes are the animated rolling-digit gadget, which
  // contains every digit from 0 to 9, so textContent must never be parsed.
  "ytd-watch-info-text #view-count",
  // Older watch-info markup.
  "#view-count.view-count",
  "ytd-video-view-count-renderer .view-count",
];

/**
 * Watch views come from a structural counter: the accessible name of the
 * current `#view-count`, where only the numeric part is read, or the settled
 * text of a `.view-count` node. A generic visible "N views" label is
 * not accepted on the watch page; cards keep their own label scan.
 */
function watchViewCount(element: HTMLElement): number | undefined {
  for (const selector of WATCH_VIEW_COUNT_SELECTORS) {
    const node = element.querySelector<HTMLElement>(selector);
    if (!node) continue;
    const aria = parseDisplayedCount(node.getAttribute("aria-label"));
    if (aria !== undefined) return aria;
    if (node.matches("ytd-watch-info-text #view-count")) continue;
    const text = parseDisplayedCount(node.textContent);
    if (text !== undefined) return text;
  }
  return undefined;
}

const WATCH_FOLLOWER_SELECTORS = [
  "#owner-sub-count",
  "#owner ytd-subscribe-button-renderer #owner-sub-count",
  "#upload-info #owner-sub-count",
  "ytd-video-owner-renderer #owner-sub-count",
];

function watchFollowerLabel(element: HTMLElement): string | null {
  for (const selector of WATCH_FOLLOWER_SELECTORS) {
    const node = element.querySelector<HTMLElement>(selector);
    const label = normalizeWhitespace(node?.textContent ?? "");
    if (label) return label;
  }
  return null;
}

const SUBSCRIBER_HINT =
  /subscribers?|訂閱者|订阅者|訂閱|订阅|登録者|チャンネル登録|구독자|abonnenten|abonnés|abonnees|suscritos|suscriptores|inscritos|iscritti|subskrybenci|subskrypcji|подписчик|abone|følgere|volgers|seuraajaa|seuraajat/i;

/** Channel-page header: classic `#subscriber-count` or the newer header view model. */
function channelFollowerLabel(): string | null {
  const direct = document.querySelector<HTMLElement>(
    "#subscriber-count, ytd-c4-tabbed-header-renderer #subscriber-count, yt-page-header-view-model #subscriber-count, ytd-channel-header-renderer #subscriber-count",
  );
  const directLabel = normalizeWhitespace(direct?.textContent ?? "");
  if (directLabel && parseDisplayedCount(directLabel) !== undefined) return directLabel;
  const headers = Array.from(
    document.querySelectorAll<HTMLElement>(
      "yt-page-header-view-model, ytd-c4-tabbed-header-renderer, ytd-channel-header-renderer, yt-page-header-renderer",
    ),
  );
  for (const header of headers) {
    for (const node of Array.from(header.querySelectorAll<HTMLElement>("span, yt-formatted-string, #subscriber-count"))) {
      if (node.children.length > 0) continue;
      const text = normalizeWhitespace(node.textContent ?? "");
      if (!text || text.length > 80 || !SUBSCRIBER_HINT.test(text)) continue;
      if (parseDisplayedCount(text) === undefined) continue;
      return text;
    }
  }
  for (const header of headers) {
    const text = normalizeWhitespace(header.textContent ?? "");
    const match = text.match(
      /\d[\d.,\s]*(?:[KkMmBbWw]|千|萬|万|億|亿|million|billion|thousand|mio|mln)?\s*(?:位)?\s*(?:subscribers?|訂閱者|订阅者|登録者|구독자|abonnenten|abonnés|inscritos|suscriptores|iscritti|subskrybenci|подписчик|abone|følgere|volgers|seuraajaa|seuraajat)/i,
    );
    if (match) {
      const label = normalizeWhitespace(match[0]);
      if (label.length <= 80 && parseDisplayedCount(label) !== undefined) return label;
    }
  }
  return null;
}

function attachFollowers(author: Author, rawLabel: string | null): Author {
  const label = normalizeWhitespace(rawLabel ?? "");
  if (!label) return author;
  const followers = parseDisplayedCount(label);
  return {
    ...author,
    followersLabel: (author.followersLabel ?? label).slice(0, 80),
    ...(followers !== undefined ? { followers: author.followers ?? followers } : {}),
  };
}

function normalizedChannelKey(value: string | undefined): string {
  return (value ?? "").trim().replace(/^@/, "").replace(/\/+$/, "").toLowerCase();
}

function sameChannel(author: Author, page: Author | null): boolean {
  if (!page) return false;
  if (author.id && page.id && author.id === page.id) return true;
  const handle = normalizedChannelKey(author.handle);
  if (handle && handle === normalizedChannelKey(page.handle)) return true;
  const url = normalizedChannelKey(author.url);
  if (url && url === normalizedChannelKey(page.url)) return true;
  const name = normalizedChannelKey(author.name);
  return Boolean(name) && name === normalizedChannelKey(page.name);
}

const COMMENT_HINT =
  /comments?|留言|評論|评论|コメント|댓글|kommentar|kommentare|comentarios|comentários|commentaires|commenti|komentarz|komentarze|комментар|yorumlar|reacties|bình luận|تعليقات/i;

function commentCountIn(header: HTMLElement): number | undefined {
  const direct = header.querySelector<HTMLElement>("#count, #title, h2, h3");
  if (direct) {
    const text = normalizeWhitespace(direct.textContent ?? "");
    if (text && (COMMENT_HINT.test(text) || direct.id === "count" || direct.matches("#title"))) {
      const count = parseDisplayedCount(text);
      if (count !== undefined) return count;
    }
  }
  for (const node of Array.from(header.querySelectorAll<HTMLElement>("span, yt-formatted-string, h2, h3"))) {
    if (node.children.length > 0) continue;
    const text = normalizeWhitespace(node.textContent ?? "");
    if (!text || !COMMENT_HINT.test(text)) continue;
    const count = parseDisplayedCount(text);
    if (count !== undefined) return count;
  }
  return undefined;
}

function watchCommentCount(doc: Document): number | undefined {
  for (const selector of ["ytd-comments-header-renderer", "yt-comments-header-view-model"]) {
    const header = doc.querySelector<HTMLElement>(selector);
    if (!header) continue;
    const count = commentCountIn(header);
    if (count !== undefined) return count;
  }
  return undefined;
}


export { DESCRIPTION_LIMIT, COUNT_UNIT_FACTORS, COUNT_UNIT_PATTERN, DISPLAY_COUNT_RE, parseGroupedNumber, parseDisplayedCount, LIKE_CONTROL_SELECTORS, LIKE_LABEL_RE, DISLIKE_LABEL_RE, controlTexts, likeControl, playerLikeCount, watchReactions, WATCH_VIEW_COUNT_SELECTORS, watchViewCount, WATCH_FOLLOWER_SELECTORS, watchFollowerLabel, SUBSCRIBER_HINT, channelFollowerLabel, attachFollowers, normalizedChannelKey, sameChannel, COMMENT_HINT, commentCountIn, watchCommentCount };
