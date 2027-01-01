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
import { isRelativeTimeText, normalizeWhitespace, parseRelativeTime } from "../../../text";
import { hasTimeCue } from "../../../time-parse";
import { EDITED_ANY_RE, EDITED_LABEL_ONLY_RE } from "../../../ui-vocab";
import { parsePermalink } from "../../../canonical";
import { extractMediaScoped, firstPoster } from "../../../media";
import { parseFollowerLabel } from "../../../profiles";
import { safeHttpUrl } from "../../../url";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import {
  rememberFacebookOpenedFrom,
  takeFacebookOpenedFrom,
} from "../../facebook-navigation";
import { FB_MONTH_DAY, FB_TIME_LABEL } from "./stats";
import { MESSAGE_SELECTOR, isCommentUnit, isInsideComment } from "./cards";
import { FB_MONTH, FB_MONTH_NAMES } from "./stats";

function fbTimeLabel(raw: string | null | undefined): { label: string; at: number | null } | null {
  const label = normalizeWhitespace(raw ?? "");
  if (!label || label.length > 80) return null;
  // Facebook renders its own UI language, not the post's language. The
  // shared parser already knows age grammar and months in many languages
  // ("Hace 3 horas", "il y a 4 heures", "3時間前"), so do not restrict it
  // to the English compact forms below.
  const sharedAt = parseRelativeTime(label);
  if (sharedAt !== null) return { label, at: sharedAt };
  // Facebook's accessible post-age label concatenates the visible short age,
  // the translated long age and an action ("4 h, Hace 4 horas, ver
  // publicación"). Parse the age segments rather than the whole sentence.
  for (const segment of label.split(/\s*[,;·|]\s*/)) {
    if (!segment || (!isRelativeTimeText(segment) && !FB_TIME_LABEL.test(segment))) continue;
    const at = parseRelativeTime(segment);
    if (at !== null) return { label, at };
  }
  if (FB_TIME_LABEL.test(label)) {
    // parseRelativeTime understands "1 day ago" but not the word form.
    const at =
      parseRelativeTime(label) ??
      parseRelativeTime(label.replace(/^(?:a|an)\s+/i, "1 "));
    return { label, at };
  }
  if (/\b\d{4}\b/.test(label) && FB_MONTH.test(label)) {
    const at = Date.parse(label);
    if (!Number.isNaN(at)) return { label, at };
  }
  // "<Mon D> at 2:30 AM" (no year) — Facebook omits the year for the
  // current one. Date.parse cannot read the "at", so do the calendar math.
  const monthDay = FB_MONTH_DAY.exec(label);
  if (monthDay) {
    const month = FB_MONTH_NAMES.indexOf(monthDay[1]!.slice(0, 3).toLowerCase());
    const day = Number(monthDay[2]);
    const atFor = (year: number): number => {
      let hour = monthDay[4] ? Number(monthDay[4]) : 0;
      const minute = monthDay[5] ? Number(monthDay[5]) : 0;
      const meridiem = monthDay[6]?.toLowerCase();
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
      return new Date(year, month, day, hour, minute).getTime();
    };
    const explicitYear = monthDay[3] ? Number(monthDay[3]) : undefined;
    let at = atFor(explicitYear ?? new Date().getFullYear());
    if (explicitYear === undefined && at > Date.now() + 86_400_000) {
      at = atFor(new Date().getFullYear() - 1);
    }
    if (!Number.isNaN(at)) return { label, at };
  }
  return null;
}

/**
 * Some Facebook timestamps ("41m", "15h") are drawn as a flex row of one
 * character per span. Every character of the original phrase is in the DOM:
 * the decoys are hidden with position:absolute, the visible characters are
 * re-ordered with CSS `order`, and the real string is only in the layout.
 * Rebuild what the browser shows from the computed styles.
 */
function fbComputedTimeLabel(element: HTMLElement): { label: string; at: number | null } | null {
  const view = element.ownerDocument.defaultView;
  if (!view) return null;
  const groups = new Map<HTMLElement, HTMLElement[]>();
  for (const glyph of Array.from(
    element.querySelectorAll<HTMLElement>("span, div, a, abbr, time, strong, b"),
  )) {
    if (glyph.childElementCount > 0 || !(glyph.textContent ?? "").includes("\u034f")) continue;
    const parent = glyph.parentElement;
    if (!parent) continue;
    const group = groups.get(parent);
    if (group) group.push(glyph);
    else groups.set(parent, [glyph]);
  }
  for (const glyphs of groups.values()) {
    if (glyphs.length < 2) continue;
    const text = glyphs
      .map((glyph) => {
        const style = view.getComputedStyle(glyph);
        return {
          char: (glyph.textContent ?? "").replace(/\u034f/g, ""),
          order: Number.parseFloat(style.order) || 0,
          hidden: style.position === "absolute" || style.position === "fixed",
        };
      })
      .filter((item) => !item.hidden && item.char.length > 0)
      .sort((a, b) => a.order - b.order)
      .map((item) => item.char)
      .join("");
    // The same technique renders the "Learn More" button; only a label that
    // parses as a time is the timestamp.
    const time = fbTimeLabel(text);
    if (time) return time;
  }
  return null;
}

/**
 * Facebook draws the "15h" age with SVG glyph sprites (or individual
 * obfuscated spans), so the visible characters are not in textContent. The
 * same label reaches assistive tech as an aria-labelledby / aria-describedby
 * reference to a plain string elsewhere in the document; read that string.
 */
function isFbRelativeLabel(label: string): boolean {
  return !FB_MONTH.test(label) && !/\b\d{4}\b/.test(label);
}

/**
 * Full-word relative labels ("19 minutes ago", "10 hours ago") live in plain
 * header text nodes, not only in an anchor span (the generic parser's shape).
 * Scan short leaf text outside the caption and comment threads in one pass,
 * checking the cheap text patterns before any ancestry work.
 */
function fbVisibleTimeLabels(element: HTMLElement): {
  absolute: { label: string; at: number | null } | null;
  relative: { label: string; at: number | null } | null;
} {
  let absolute: { label: string; at: number | null } | null = null;
  let relative: { label: string; at: number | null } | null = null;
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("span, a, abbr, time, strong, b, div"),
  )) {
    if (node.childElementCount > 0) continue;
    const raw = node.textContent ?? "";
    if (raw.length < 2 || raw.length > 80) continue;
    if (!hasTimeCue(raw)) continue;
    const text = normalizeWhitespace(raw);
    if (!text || text.length > 40) continue;
    const time = fbTimeLabel(text);
    if (!time) continue;
    const isRelative = isFbRelativeLabel(time.label);
    if (isRelative ? relative : absolute) continue;
    if (node.closest(MESSAGE_SELECTOR)) continue;
    let inComment = false;
    for (let cur: Element | null = node; cur && cur !== element; cur = cur.parentElement) {
      if (isCommentUnit(cur as HTMLElement)) {
        inComment = true;
        break;
      }
    }
    if (inComment) continue;
    if (isRelative) relative = time;
    else absolute = time;
    if (absolute && relative) break;
  }
  return { absolute, relative };
}

function fbPostedLabel(element: HTMLElement): { label: string | null; at: number | null } {
  const plain = postedLabelFrom(element);
  // A relative age is only a fallback: the same card can carry an exact
  // absolute date ("<Mon D> at 4:00 PM") that the generic parser skips.
  if (plain.label && !isFbRelativeLabel(plain.label)) return plain;
  let relativeFallback: { label: string; at: number | null } | null =
    plain.label && isFbRelativeLabel(plain.label) ? { label: plain.label, at: plain.at } : null;
  const keep = (
    candidate: { label: string; at: number | null } | null,
  ): { label: string; at: number | null } | null => {
    if (!candidate) return null;
    if (!isFbRelativeLabel(candidate.label)) return candidate;
    if (!relativeFallback) relativeFallback = candidate;
    return null;
  };
  const doc = element.ownerDocument;
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>("[aria-labelledby], [aria-describedby]"),
  )) {
    const ids = `${node.getAttribute("aria-labelledby") ?? ""} ${node.getAttribute("aria-describedby") ?? ""}`
      .split(/\s+/)
      .filter(Boolean);
    for (const id of ids) {
      const absolute = keep(fbTimeLabel(doc.getElementById(id)?.textContent));
      if (absolute) return absolute;
    }
  }
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[aria-label], [title]"))) {
    const absolute = keep(fbTimeLabel(node.getAttribute("aria-label") ?? node.getAttribute("title")));
    if (absolute) return absolute;
  }
  const visible = fbVisibleTimeLabels(element);
  if (visible.absolute) return visible.absolute;
  if (visible.relative) return visible.relative;
  const computed = fbComputedTimeLabel(element);
  if (computed) return computed;
  return relativeFallback ?? plain;
}

const FB_CREATION_TIME_SCRIPT = /"post_id":"(\d+)"[\s\S]{0,4000}?"creation_time":(\d+)/g;
const FB_CREATION_TIME_MIN = 1_000_000_000;
const FB_CREATION_TIME_MAX = 4_000_000_000;
const FB_POST_ID_FROM_HREF = [
  /\/posts\/(\d{6,})(?:[/?#]|$)/,
  /\/permalink\/(\d{6,})(?:[/?#]|$)/,
  /\/videos\/(\d{6,})(?:[/?#]|$)/,
  /\/reel\/(\d{6,})(?:[/?#]|$)/,
  /[?&]story_fbid=(\d{6,})/,
  /[?&]fbid=(\d{6,})/,
];

interface FbCreationIndex {
  size: number;
  map: Map<string, number>;
}

const fbCreationIndexCache = new WeakMap<Document, FbCreationIndex>();

/** A Relay `creation_time` is epoch seconds: usually a number, sometimes a string. */
function fbCreationSeconds(value: unknown): number | null {
  const seconds =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(seconds) || seconds < FB_CREATION_TIME_MIN || seconds > FB_CREATION_TIME_MAX) {
    return null;
  }
  return seconds;
}

function fbCreationPostId(value: unknown): string | null {
  if (typeof value === "string") return /^\d+$/.test(value) ? value : null;
  // JSON numbers above 2^53 cannot carry a 16–17 digit Facebook id exactly.
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

/** Comment nodes can repeat the parent post's id, but not the post's age. */
function fbIsCommentRecord(record: Record<string, unknown>): boolean {
  const typename = record.__typename;
  if (typeof typename === "string" && /comment/i.test(typename)) return true;
  for (const key of ["comment_id", "comment_instance_id", "legacy_comment_id"]) {
    const value = record[key];
    if (typeof value === "string" || typeof value === "number") return true;
  }
  return false;
}

/**
 * Walk one decoded Relay payload instead of trusting the shape-sensitive
 * regex below. Only an object that directly owns both `post_id` and
 * `creation_time` is a candidate: timestamps on a comment, a shared story or
 * an unrelated node must not answer for this card's post. Traversal is
 * depth-first in payload order so the first candidate for a post id wins
 * (the same precedence the regex fallback has always used).
 */
function fbCollectCreationTimes(root: unknown, into: Map<string, number>): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) stack.push(value[i]);
      continue;
    }
    const record = value as Record<string, unknown>;
    const id = fbCreationPostId(record.post_id);
    if (id !== null && !into.has(id) && !fbIsCommentRecord(record)) {
      const seconds = fbCreationSeconds(record.creation_time);
      if (seconds !== null) into.set(id, seconds * 1000);
    }
    const children = Object.values(record);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}

/**
 * The feed ships its Relay payload as inline JSON. Each story node carries
 * `post_id` and `creation_time` (epoch seconds) next to each other, whatever
 * the UI language is. Index it once per document snapshot.
 */
function fbCreationIndex(doc: Document): Map<string, number> {
  const scripts = Array.from(doc.querySelectorAll("script")).filter((script) =>
    (script.textContent ?? "").includes("creation_time"),
  );
  let size = 0;
  for (const script of scripts) size += (script.textContent ?? "").length + 1;
  const cached = fbCreationIndexCache.get(doc);
  if (cached && cached.size === size) return cached.map;
  const map = new Map<string, number>();
  // Decoded Relay JSON first: it survives the whitespace, key-order and
  // array/nesting shapes that defeat the text regex.
  for (const script of scripts) {
    const text = script.textContent ?? "";
    let payload: unknown;
    try {
      payload = JSON.parse(text.trim());
    } catch {
      continue;
    }
    fbCollectCreationTimes(payload, map);
  }
  // The historical regex stays as a fallback for truncated or otherwise
  // malformed scripts. It only fills post ids the structured pass missed.
  for (const script of scripts) {
    const text = script.textContent ?? "";
    const pattern = new RegExp(FB_CREATION_TIME_SCRIPT.source, "g");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const id = match[1];
      const seconds = Number(match[2]);
      if (!id || !Number.isFinite(seconds) || seconds < FB_CREATION_TIME_MIN || seconds > FB_CREATION_TIME_MAX) continue;
      if (!map.has(id)) map.set(id, seconds * 1000);
    }
  }
  fbCreationIndexCache.set(doc, { size, map });
  return map;
}

/**
 * Structural publish time: look up this card's post id in the Relay JSON
 * instead of parsing the localized age label ("6h", "vor 6 Std.", "6時間前"…).
 */
function fbCreationTime(element: HTMLElement): number | null {
  const doc = element.ownerDocument;
  const ids = new Set<string>();
  const nodes: Array<Pick<HTMLAnchorElement, "getAttribute">> = [
    element,
    ...Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]")),
  ];
  for (const node of nodes) {
    const href = node.getAttribute?.("href") ?? "";
    for (const pattern of FB_POST_ID_FROM_HREF) {
      const id = pattern.exec(href)?.[1];
      if (id) ids.add(id);
    }
  }
  if (ids.size === 0) return null;
  const index = fbCreationIndex(doc);
  for (const id of ids) {
    const at = index.get(id);
    if (at !== undefined) return at;
  }
  return null;
}

const FB_DOM_LANG_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** Only a real BCP-47-ish tag (the same shape validate.ts accepts). */
function fbDomLangTag(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const tag = raw.trim().replace(/_/g, "-");
  return tag.length <= 35 && FB_DOM_LANG_TAG.test(tag) ? tag : undefined;
}

/** Nearest `lang` on the node's ancestor chain (ends at <html>). */
function fbNearestLang(node: Element | null | undefined): string | undefined {
  let current: Element | null = node ?? null;
  while (current) {
    const tag = fbDomLangTag(current.getAttribute("lang"));
    if (tag) return tag;
    current = current.parentElement;
  }
  return undefined;
}

/** The message node's own language wins over the page's `<html lang>`. */
function fbLangTag(message: HTMLElement | null, fallback: HTMLElement): string | undefined {
  if (message) {
    const own = fbDomLangTag(message.getAttribute("lang"));
    if (own) return own;
    const inner = message.querySelector("[lang]");
    const innerTag = inner ? fbDomLangTag(inner.getAttribute("lang")) : undefined;
    if (innerTag) return innerTag;
  }
  return fbNearestLang(message ?? fallback);
}

// Facebook localizes the "Edited" marker; keep the common interface languages
// next to the English/CJK forms. The structural time reader above is what
// makes the flag possible at all — this only reads the visible marker.
const FB_EDITED_MARK = EDITED_ANY_RE;
const FB_EDITED_EXACT = EDITED_LABEL_ONLY_RE;

function looksLikeFbTime(text: string): boolean {
  return (
    /\b\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo|months?|y|yrs?|years?)\b/i.test(
      text,
    ) ||
    /\d+\s*(?:Std\.?|Stunden?|Min\.?|Minuten?|Sek\.?|Sekunden?|heures?|jours?|semaines?|mois|ans?|horas?|d[ií]as?|semanas?|meses?|años?|ore|giorni|settimane|mesi|anni|saat|dakika|gün|godz\.?|uren|dagen|weken|maanden|jaar|時間|分|秒|日|시간|분|초|ч|мин|дн|нед)/i.test(
      text,
    ) ||
    /\b(?:just now|yesterday)\b/i.test(text) ||
    /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(text)
  );
}

/**
 * Facebook labels an edited post "· Edited" beside its timestamp. The label
 * shows up in postedLabelFrom ("2h · Edited") or as its own text node in the
 * header. The message body and comments are off limits so a caption that
 * mentions "Edited" cannot set the flag.
 */
function fbEdited(element: HTMLElement, postedLabel: string | null): boolean {
  if (postedLabel && FB_EDITED_MARK.test(postedLabel)) return true;
  const message = element.querySelector<HTMLElement>(MESSAGE_SELECTOR);
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("span, div"))) {
    if (node.children.length > 0) continue;
    if (message?.contains(node)) continue;
    if (isInsideComment(node, element)) continue;
    const text = normalizeWhitespace(node.textContent || "");
    // A single compact label ("2 h · Edited") is its own edited marker.
    if (text.length <= 40 && FB_EDITED_MARK.test(text) && looksLikeFbTime(text)) return true;
    if (!FB_EDITED_EXACT.test(text)) continue;
    const header = normalizeWhitespace(node.parentElement?.parentElement?.textContent || "");
    if (header.length <= 120 && looksLikeFbTime(header)) return true;
  }
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[aria-label], [title]"))) {
    if (message?.contains(node)) continue;
    if (isInsideComment(node, element)) continue;
    const label = normalizeWhitespace(node.getAttribute("aria-label") ?? node.getAttribute("title") ?? "");
    if (!label || label.length > 80) continue;
    if (
      FB_EDITED_MARK.test(label) &&
      (FB_EDITED_EXACT.test(label) || looksLikeFbTime(label))
    ) {
      return true;
    }
  }
  return false;
}


export { fbTimeLabel, fbComputedTimeLabel, isFbRelativeLabel, fbVisibleTimeLabels, fbPostedLabel, FB_CREATION_TIME_SCRIPT, FB_POST_ID_FROM_HREF, fbCreationIndexCache, fbCreationIndex, fbCreationTime, FB_DOM_LANG_TAG, fbDomLangTag, fbNearestLang, fbLangTag, FB_EDITED_MARK, FB_EDITED_EXACT, looksLikeFbTime, fbEdited };
export type { FbCreationIndex };
