import {
  authorIdFromHref,
  buildDraft,
  DEFAULT_STAT_RULES,
  findCardsByPermalinks,
  genericText,
  isPlausibleAuthor,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import { parsePermalink } from "../../../canonical";
import { extractMediaScoped, firstPoster } from "../../../media";
import { parseFollowerLabel } from "../../../profiles";
import {
  CHROME_TEXT_PREFIX_RE,
  FRIEND_SUGGESTION_ACTION_RE,
  FRIEND_SUGGESTION_HEADER_RE,
} from "../../../ui-vocab";
import { safeHttpUrl } from "../../../url";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import {
  rememberFacebookOpenedFrom,
  takeFacebookOpenedFrom,
} from "../../facebook-navigation";

// Group photo-album cards render their caption together with album chrome in
// the same text-node stream: a domain-like label, "Photos from <name>'s
// post", an opaque tracking token and a "+15" overflow count. These are never
// caption text; drop whole lines that are only that chrome.
const FB_ALBUM_PLUS_COUNT = /^\+\d[\d.,]*\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?$/;
const FB_ALBUM_PHOTOS_FROM = /^photos? from .+['’]s post$/i;
const FB_ALBUM_DOMAIN_ONLY =
  /^(?:https?:\/\/)?(?:www\.)?(?:[A-Za-z0-9-]+\.)+(?:com|net|org|io|co|hk|tw|cn|me|app|gg|xyz|tv|info|biz|site|top|online|link|ly|edu|gov|uk|us|jp|kr|sg|mo|cc|ai)(?::\d+)?(?:\/[^\s]*)?$/i;
const FB_ALBUM_OPAQUE_TOKEN = /^(?=[A-Za-z0-9_-]{24,}$)(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9_-]+$/;
const FB_ALBUM_CONCAT = /^[^\s]+photos? from .+['’]s post/i;
// Photo-permalink boilerplate ("This photo is from a post. / View post /
// Comments") is card chrome, never a caption. Dropping it here lets the clean
// caption from the parent post replace it on a later capture.
const FB_PHOTO_WRAPPER_LINE = /^(?:this photo is from a post\.?|view post|comments?)$/i;

/**
 * Text fallback for cards without a message container. Image-first posts put
 * the words in the image; Facebook leaks them through screen-reader chrome
 * ("Accounts with a verified badge … · <caption>") or the image alt text.
 * Strip that chrome so the caption is what gets stored.
 */
function cleanFallbackText(raw: string): string {
  const visible = raw.replace(/[\u034f\u0360-\u036f\u200b-\u200f\u2060\ufeff]/g, "");
  const lines: string[] = [];
  for (let line of visible.split(/\n+/)) {
    line = line.replace(/\s+/g, " ").replace(/^[·•]\s*/, "").trim();
    if (!line) continue;
    const accounts = line.match(/\baccounts? with a verified badge\b/i);
    if (accounts) {
      const after = line.slice(accounts.index ?? 0);
      const dot = after.indexOf("·");
      line = dot >= 0 ? after.slice(dot + 1).trim() : "";
    }
    line = line.replace(/^(?:facebook\b[\s·]*)+/i, "").trim();
    if (!line) continue;
    // Facebook prepends an obfuscated accessibility label
    // ("s S t d p o e r o n …") to the OCR caption on image-first posts.
    const dot = line.indexOf(" · ");
    if (dot > 0) {
      const headTokens = line.slice(0, dot).split(/\s+/).filter(Boolean);
      const shortHead = headTokens.filter((token) => /^[A-Za-z0-9]{1,2}$/.test(token)).length;
      if (headTokens.length >= 4 && shortHead / headTokens.length >= 0.6) {
        line = line.slice(dot + 3).trim();
      }
    }
    if (!line) continue;
    if (
      CHROME_TEXT_PREFIX_RE.test(line) &&
      line.length < 80
    ) {
      continue;
    }
    // "People you may know" shelves are not post text; when the module slips
    // into a card, keep the card's own words only.
    if (
      (FRIEND_SUGGESTION_HEADER_RE.test(line) ||
        FRIEND_SUGGESTION_ACTION_RE.test(line) ||
        /^(?:see all|查看全部|查看更多|mutual friends?|共同朋友|\d+\s+(?:mutual friends?|位共同朋友|个共同好友))$/i.test(
          line,
        ))
    ) {
      continue;
    }
    // Photo permalink wrapper chrome (not the post's words).
    if (FB_PHOTO_WRAPPER_LINE.test(line)) continue;
    // Photo-album UI chrome that leaks into text nodes on group posts.
    if (FB_ALBUM_PLUS_COUNT.test(line)) continue;
    if (FB_ALBUM_PHOTOS_FROM.test(line)) continue;
    if (FB_ALBUM_DOMAIN_ONLY.test(line)) continue;
    if (FB_ALBUM_OPAQUE_TOKEN.test(line)) continue;
    // If textContent glued the spans together without a separator
    // ("example.comPhotos from …'s post<token>"), strip the same chrome in
    // place. Only lines where the Photos-from phrase is glued to a domain are
    // touched, so an ordinary sentence that happens to mention a post stays
    // whole.
    if (FB_ALBUM_CONCAT.test(line)) {
      line = line
        .replace(/photos? from .+?['’]s post/gi, " ")
        .replace(
          /(?:https?:\/\/)?(?:[A-Za-z0-9-]+\.)+(?:com|net|org|io|co|hk|tw|cn|me|app|gg|xyz|tv|info|biz|site|top|online|link|ly|edu|gov|uk|us|jp|kr|sg|mo|cc|ai)\b/gi,
          " ",
        )
        .replace(
          /\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]+\b/g,
          " ",
        )
        .replace(/\s+/g, " ")
        .trim();
      if (!line) continue;
    }
    const tokens = line.split(/\s+/);
    if (tokens.length >= 6) {
      const short = tokens.filter((token) => /^[A-Za-z0-9]{1,2}$/.test(token)).length;
      if (short / tokens.length >= 0.5 && !/[\u3400-\u9fff]/.test(line)) {
        continue;
      }
    }
    if (/^[A-Za-z0-9]{1,2}(?:\s+[A-Za-z0-9]{1,2}){5,}$/.test(line)) continue;
    lines.push(line);
  }
  return normalizeWhitespace(lines.join("\n"));
}

/**
 * "0:15" / "1:02:03" → seconds. Returns undefined for malformed clocks or a
 * zero-length time, so a placeholder never becomes a stored duration.
 */
function fbClockSeconds(value: string): number | undefined {
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const hours = match[1] === undefined ? 0 : Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (seconds >= 60 || (match[1] !== undefined && minutes >= 60)) return undefined;
  const total = hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : undefined;
}

/** "0:02 of 0:15" / "0:02 / 0:15" → 15 (the total, never the elapsed time). */
function fbClockPairTotal(text: string): number | undefined {
  if (text.length > 48) return undefined;
  const match = /(\d{1,3}:\d{2}(?::\d{2})?)\s*(?:of|[\/／])\s*(\d{1,3}:\d{2}(?::\d{2})?)/i.exec(text);
  if (!match) return undefined;
  return fbClockSeconds(match[2] ?? "");
}

/**
 * Duration of a Facebook video card. The loaded <video> is authoritative when
 * its metadata has arrived; otherwise read the player's visible current /
 * total clock (and the slider's aria-valuetext) inside the Video player group.
 * Only player chrome is scanned, never the caption, so times mentioned in the
 * post text can never become durationSec.
 */
function fbDurationSec(element: HTMLElement): number | undefined {
  for (const video of Array.from(element.querySelectorAll<HTMLVideoElement>("video"))) {
    let seconds = Number.NaN;
    try {
      seconds = Number(video.duration);
    } catch {
      seconds = Number.NaN;
    }
    if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds);
  }
  const scopes = Array.from(element.querySelectorAll<HTMLElement>('[aria-label="Video player"]'));
  if (scopes.length === 0) {
    const parent = element.querySelector<HTMLVideoElement>("video")?.parentElement;
    if (parent) scopes.push(parent);
  }
  for (const scope of scopes) {
    for (const slider of Array.from(scope.querySelectorAll<HTMLElement>('[role="slider"][aria-valuetext]'))) {
      const total = fbClockPairTotal(slider.getAttribute("aria-valuetext") ?? "");
      if (total !== undefined) return total;
    }
    const tokens: { clock?: number; separator?: boolean }[] = [];
    for (const node of Array.from(scope.querySelectorAll<HTMLElement>('span, [dir="auto"]'))) {
      const text = normalizeWhitespace(node.innerText || node.textContent || "");
      if (!text || text.length > 24) continue;
      const pairTotal = fbClockPairTotal(text);
      if (pairTotal !== undefined) return pairTotal;
      if (/^[\/／]$/.test(text) || /^of$/i.test(text)) {
        tokens.push({ separator: true });
        continue;
      }
      const clock = fbClockSeconds(text);
      if (clock !== undefined) tokens.push({ clock });
    }
    for (let i = 0; i < tokens.length; i += 1) {
      if (!tokens[i]!.separator) continue;
      let left = i - 1;
      while (left >= 0 && tokens[left]!.separator) left -= 1;
      let right = i + 1;
      while (right < tokens.length && tokens[right]!.separator) right += 1;
      const total = tokens[right]?.clock;
      if (total !== undefined && tokens[left]?.clock !== undefined) return total;
    }
  }
  return undefined;
}



export { FB_ALBUM_PLUS_COUNT, FB_ALBUM_PHOTOS_FROM, FB_ALBUM_DOMAIN_ONLY, FB_ALBUM_OPAQUE_TOKEN, FB_ALBUM_CONCAT, FB_PHOTO_WRAPPER_LINE, cleanFallbackText, fbClockSeconds, fbClockPairTotal, fbDurationSec };
