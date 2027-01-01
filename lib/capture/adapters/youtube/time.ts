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
import { hasAgoMarker, isRelativeTimeText, parseRelativeTime } from "../../../time-parse";
import { normalizeWhitespace } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { metadataRows } from "./cards";

/**
 * Reads a relative age from a label. Some labels prefix what happened
 * ("Premiered 2 hours ago", "直播時間：<N> 小時前") or carry the age after
 * viewing figures ("觀看次數：26萬次 · 2 個月前"). When the whole text does
 * not parse, the trailing separator/word segment is tried — no UI word is
 * hard-coded, so the same positional rule works in every locale.
 */
function ageFromText(text: string): { label: string; at: number } | null {
  const parse = (value: string): number | null => parseRelativeTime(value);
  const direct = parse(text);
  if (direct !== null) return { label: text, at: direct };
  const segments = text
    .split(/[·•：:]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (segments.length > 1) {
    const tail = segments[segments.length - 1]!;
    const at = parse(tail);
    if (at !== null) return { label: tail, at };
  }
  const words = text.split(/\s+/).filter(Boolean);
  for (let index = 1; index < words.length; index += 1) {
    const tail = words.slice(index).join(" ");
    const at = parse(tail);
    if (at !== null) return { label: tail, at };
  }
  return null;
}

function ageLabel(element: HTMLElement): { label: string | null; at: number | null } {
  // New lockup metadata rows: the age is the last text of a row that holds
  // several items (views + age). Reading it by position works in any UI
  // language; the shared parser converts relative words from every UI locale
  // we recognise, otherwise the label is still stored verbatim.
  const rows = metadataRows(element);
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.length < 2) continue;
    const label = row[row.length - 1]!;
    const parsed = ageFromText(label);
    if (parsed) return parsed;
    // Keep an age label the shared parser does not know verbatim, but do not
    // turn arbitrary trailing metadata — a live viewer count such as
    // "<N> 人正在觀看" — into the post's age.
    if (looksLikeRelativeAge(label)) return { label, at: null };
  }
  const texts = new Set<string>();
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(
      "#metadata-line span, .inline-metadata-item, yt-content-metadata-view-model span, [class*='MetadataSubhead']",
    ),
  )) {
    const text = normalizeWhitespace(node.textContent ?? "");
    if (text) texts.add(text);
  }
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[aria-label]"))) {
    const text = normalizeWhitespace(node.getAttribute("aria-label") ?? "");
    if (text) texts.add(text);
  }
  // Metadata spans put the age last (views first), and some compact view
  // counts ("12m") look like durations. Prefer the last age-shaped label.
  for (const text of Array.from(texts).reverse()) {
    if (!looksLikeRelativeAge(text)) continue;
    const parsed = ageFromText(text);
    if (parsed) return parsed;
  }
  return { label: null, at: null };
}

/** True for "2 days ago"-shaped tails in any supported locale. */
function looksLikeRelativeAge(text: string): boolean {
  if (isRelativeTimeText(text)) return true;
  const segments = text
    .split(/[·•：:]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (segments.some((part) => isRelativeTimeText(part))) return true;
  const words = text.split(/\s+/).filter(Boolean);
  for (let index = 1; index < words.length; index += 1) {
    if (isRelativeTimeText(words.slice(index).join(" "))) return true;
  }
  // Unrecognised unit spellings may still end in a known localized "ago"
  // word; never let a viewer-count label pass as an age.
  return hasAgoMarker(text);
}

export { ageFromText, ageLabel };
