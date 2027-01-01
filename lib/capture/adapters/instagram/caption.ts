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
import { isPlatformGeneratedAlt } from "../../alt-text";
import { extractMediaScoped, mediaDedupeKey } from "../../../media";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import { instagramShortcodeTime } from "../../id-time";
import type { MediaRef } from "../../../types";
import { IG_CHROME_WORDS, IG_COUNT_ONLY, IG_LEAD_AD, IG_LEAD_CTA, IG_TRAILING_CHROME, igProfileHandle, igTextWithoutVerifiedBadges, insideComment, owns, parseIgAnchor } from "./author";
import { audienceHandle } from "./time";
import { igTileGridPath } from "./explore";
import { parsePermalink, type Permalink } from "../../../canonical";
import { detectAdSignals } from "../../flags";
import { parseFollowerLabel } from "../../../profiles";
import {
  AD_LABELS,
  EDITED_MARKERS,
  TRANSLATED_FROM_RE,
  TRANSLATION_CONTROL_SUFFIX_RE,
  TRANSLATION_LABELS,
  escapeRegExp,
} from "../../../ui-vocab";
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

/** Strip ad/CTA chrome and the truncated-caption affordance from a caption. */
function uiLabels(labels: readonly string[]): string {
  return Array.from(new Set(labels))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
}

const IG_CAPTION_AD_PREFIX = new RegExp(`^(?:${uiLabels(AD_LABELS)})\\s+`, "iu");
// Same rule as the Facebook reel cleanup: a label is chrome only as a whole
// line or after punctuation/a separator, never as a bare trailing word.
const IG_TRANSLATION_LINE = new RegExp(
  `^(?:${uiLabels(TRANSLATION_LABELS)}|translated\\s+(?:from|by)\\s+\\S.*)$`,
  "iu",
);
const IG_TRANSLATION_INLINE = new RegExp(
  `([.!?。！？…])\\s+(?:${uiLabels(TRANSLATION_LABELS)})\\s*$`,
  "iu",
);
const IG_TRANSLATION_DELIMITED = new RegExp(
  `\\s*[·•—–|]\\s*(?:${uiLabels(TRANSLATION_LABELS)})\\s*$`,
  "iu",
);

/** Remove only unambiguous Instagram translation chrome, preserving prose. */
export function stripIgCaptionTranslationSuffix(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean);
  while (lines.length > 0 && IG_TRANSLATION_LINE.test(lines[lines.length - 1]!)) lines.pop();
  if (lines.length === 0) return "";
  const last = lines.length - 1;
  lines[last] = lines[last]!
    .replace(IG_TRANSLATION_INLINE, "$1")
    .replace(IG_TRANSLATION_DELIMITED, "")
    .trim();
  return lines.join("\n").trim();
}
const IG_CAPTION_EDITED = new RegExp(
  `(?<![\\p{L}\\p{M}])(?:${uiLabels(EDITED_MARKERS)})(?![\\p{L}\\p{M}])`,
  "giu",
);
/**
 * Controls that tell us Instagram is currently rendering a *translated*
 * caption (the button offers to return to the original). "See translation"
 * / "Translate" are deliberately absent: those are the affordances shown
 * while the original-language caption is still on screen, and treating them
 * as a translation would file identical DOM and payload text as original.
 * Mirrors the labels in TRANSLATION_EXTRA_LABELS (ui-vocab) plus the two
 * English ones from TRANSLATION_LABELS.
 */
const IG_SHOW_ORIGINAL_LABELS = [
  "show original",
  "see original",
  "view original",
  "hide translation",
  "original anzeigen",
  "originaltext anzeigen",
  "mostra originale",
  "mostra testo originale",
  "mostrar original",
  "ver original",
  "ver texto original",
  "voir l'original",
  "voir l’original",
  "pokaż oryginał",
  "показать оригинал",
  "показати оригінал",
  "orijinali gör",
  "orijinal metni gör",
  "xem nguyên văn",
  "lihat asli",
  "عرض الأصل",
  "ดูต้นฉบับ",
  "הצג מקור",
  "εμφάνιση πρωτοτύπου",
  "visa original",
  "näytä alkuperäinen",
  "zobrazit originál",
  "eredet megjelenítése",
  "vezi originalul",
  "原文",
  "原文を表示",
  "원문 보기",
];
const IG_SHOW_ORIGINAL_RE = new RegExp(
  `^(?:${IG_SHOW_ORIGINAL_LABELS.map(escapeRegExp).join("|")})$`,
  "iu",
);

export interface IgCaptionTranslationState {
  /** True only when the DOM currently shows a translated caption. */
  translated: boolean;
  /** Human-readable source language label ("Chinese"), never a lang tag. */
  translatedFrom?: string;
}

/** Recover the source-language label from "Translated from <language>" rows. */
function igTranslatedFrom(text: string): string | undefined {
  const match = text.match(TRANSLATED_FROM_RE);
  if (!match) return undefined;
  let label = normalizeWhitespace(match[1]!.replace(TRANSLATION_CONTROL_SUFFIX_RE, ""))
    .replace(/^[\s:：·•\-–—]+/, "")
    .replace(/[\s:：·•\-–—.,]+$/, "");
  if (!label || label.length > 40) return undefined;
  // Language names only: reject a wrapper whose text glued caption prose onto
  // the marker ("Translated from Chinese<caption words>").
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .()'’,-]*$/u.test(label)) return undefined;
  return label;
}

/**
 * Read translation state from the card without touching (or clicking) it.
 * The caption node itself is skipped, so a caption that happens to say
 * "Translated from..." can never mark itself as a translation. Comment
 * translations are excluded too: only this post's caption matters.
 */
export function igCaptionTranslationState(
  element: HTMLElement,
  captionNode: HTMLElement | null,
): IgCaptionTranslationState {
  let translated = false;
  let translatedFrom: string | undefined;
  const nodes = Array.from(
    element.querySelectorAll<HTMLElement>("span, div, button, [role='button'], [aria-label]"),
  );
  for (const node of nodes) {
    if (captionNode?.contains(node)) continue;
    if (insideComment(node)) continue;
    const raw = normalizeWhitespace(node.textContent ?? "");
    const aria = normalizeWhitespace(node.getAttribute("aria-label") ?? "");
    for (const text of [raw, aria]) {
      if (!text || text.length > 120) continue;
      const label = igTranslatedFrom(text);
      if (label) {
        translated = true;
        // "Translated by AI" is a translation mark, not a language name.
        if (!/^translated\s+by\b/i.test(text) && (!translatedFrom || label.length < translatedFrom.length)) {
          translatedFrom = label;
        }
        continue;
      }
      // Whole-node controls only: a container's text that merely includes
      // "Show original" is not the control itself. TRANSLATION_CONTROL_SUFFIX_RE
      // covers all the localized "show original" labels.
      const remainder = text.replace(TRANSLATION_CONTROL_SUFFIX_RE, "").trim();
      if (remainder === "" && IG_SHOW_ORIGINAL_RE.test(text)) translated = true;
    }
  }
  return { translated, translatedFrom };
}

export interface IgCaptionSelection {
  text: string;
  /** The original-language caption when `text` is a visible translation. */
  sourceText?: string;
  /** Source-language label shown with a visible translation. */
  translatedFrom?: string;
  /** True when `text` is the translation the reader actually saw. */
  translated: boolean;
}

/**
 * Pick the caption while keeping translation state in mind. When the page
 * currently shows a translated caption, the embedded `caption.text` is the
 * original (Instagram does not ship its translation in the payload), so the
 * visible translation stays `text` and the payload copy becomes sourceText.
 * Otherwise the previous "more complete copy wins" rule is unchanged: the
 * embedded caption can replace a clamped, shorter or missing DOM caption.
 */
export function chooseIgCaption(
  visibleInput: string,
  structuredInput: string | undefined,
  translation: IgCaptionTranslationState,
): IgCaptionSelection {
  const visible = normalizeWhitespace(visibleInput);
  const structured = normalizeWhitespace(structuredInput ?? "");
  const clamped = /(?:…|\.{3})$/.test(visible);
  if (translation.translated && visible) {
    return {
      text: visible,
      sourceText: structured && structured !== visible ? structured : undefined,
      translatedFrom: translation.translatedFrom,
      translated: true,
    };
  }
  let text = visible;
  if (structured && (!visible || clamped || structured.length >= visible.length)) text = structured;
  return { text, translated: false };
}


function cleanIgCaption(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/\u00a0/g, " ").trim())
    .filter(Boolean);
  while (lines.length > 0 && (IG_LEAD_AD.test(lines[0]!) || IG_LEAD_CTA.test(lines[0]!))) lines.shift();
  while (lines.length > 0 && IG_TRAILING_CHROME.test(lines[lines.length - 1]!)) lines.pop();
  let text = normalizeWhitespace(lines.join("\n"));
  // Flattened ad text ("Ad Learn more Welcome…") arrives on one line via some surfaces.
  if (IG_CAPTION_AD_PREFIX.test(text)) {
    text = text.replace(IG_CAPTION_AD_PREFIX, "");
    text = text.replace(new RegExp(`^${IG_LEAD_CTA.source.slice(1, -1)}\\s+`, "iu"), "");
  }
  text = stripTruncation(text);
  text = stripIgCaptionTranslationSuffix(text);
  // A "… more" affordance often arrives as a separate line, so after the
  // trailing chrome line is dropped the caption still ends with an ellipsis.
  text = text.replace(/\s*(?:…|\.{3})\s*$/u, "").trim();
  return text;
}

function isIgChromeText(text: string): boolean {
  const value = text.trim();
  if (!value) return true;
  if (/also from meta/i.test(value)) return true;
  if (/^(?:home\s+)?reels?\s+messages\b/i.test(value)) return true;
  if (/^(?:home|reels|messages|search|notifications|create|profile|explore|more)$/i.test(value)) return true;
  // A flattened nav shell may carry an author label in front of the menu
  // ("HomeHome Home Reels Messages Search …"). Treat text that is mostly
  // chrome words as page chrome, but only for multi-word blocks so a real
  // caption mentioning "follow" or "more" is untouched.
  const tokens = value
    .toLowerCase()
    .replace(/[•·|,，。.!！?？]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length >= 4) {
    const chrome = tokens.filter((token) => IG_CHROME_WORDS.has(token)).length;
    if (chrome / tokens.length >= 0.6) return true;
  }
  return false;
}

function escapeRegExpText(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const IG_TIME_TOKEN =
  "\\d+\\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo|months?|y|yrs?|years?)(?:\\s*ago)?";

/**
 * A detail drawer prints the post header in the same block as the caption:
 * "example.user Edited•<N> h<region>《 #Topic 》…". Recognize the header-only
 * child of the caption wrapper so it can be left out of the caption text.
 */
function isIgCaptionHeader(text: string, author: Author): boolean {
  const value = normalizeWhitespace(text);
  if (!value || value.length > 70) return false;
  const names = Array.from(
    new Set(
      [author.name, author.handle]
        .map((name) => normalizeWhitespace(name ?? "").replace(/^@/, "").toLowerCase())
        .filter(Boolean),
    ),
  );
  if (names.length === 0) return false;
  if (!names.some((name) => value.toLowerCase().includes(name))) return false;
  if (!new RegExp(IG_TIME_TOKEN, "i").test(value)) return false;
  let rest = value.toLowerCase();
  for (const name of names.sort((a, b) => b.length - a.length)) {
    rest = rest.replace(new RegExp(escapeRegExpText(name), "gi"), " ");
  }
  rest = rest
    .replace(/\bverified\b/gi, " ")
    .replace(IG_CAPTION_EDITED, " ")
    .replace(/[•·]/g, " ")
    .replace(new RegExp(IG_TIME_TOKEN, "gi"), " ")
    .replace(/\s+/g, " ")
    .trim();
  return rest.length === 0;
}

/**
 * The rendered drawer marks the timestamp with `<time datetime>`; only its
 * visible label is localized ("3 d", "3 д", "۳ روز"). A header-only child
 * that carries that element and names this card's author is proven by the DOM,
 * so the English time-token vocabulary above is not the gate in that layout.
 */
function isIgStructuralCaptionHeader(node: Element, author: Author): boolean {
  const time = node.querySelector("time[datetime]");
  if (!time || !(time.getAttribute("datetime") ?? "").trim()) return false;
  const value = normalizeWhitespace(node.textContent || "");
  if (!value || value.length > 140) return false;
  const names = [author.name, author.handle]
    .map((name) => normalizeWhitespace(name ?? "").replace(/^@/, "").toLowerCase())
    .filter(Boolean);
  return names.some((name) => value.toLowerCase().includes(name));
}

/**
 * Read the caption body from a `dir="auto"` node. On the detail drawer the
 * node wraps two children: the author/time header and the caption span. On
 * the feed the same node is just the caption (sometimes with a redundant
 * nested `dir="auto"` span), so only an actual header child is removed.
 */
function igCaptionBody(node: HTMLElement, author: Author): { text: string; hasHeader: boolean } {
  let body: Element = node;
  // Descend through single-child wrappers until the header/caption split.
  for (let depth = 0; depth < 4; depth++) {
    const children = Array.from(body.children);
    if (children.length !== 1) break;
    body = children[0]!;
  }
  const children = Array.from(body.children);
  if (
    children.length >= 2 &&
    (isIgStructuralCaptionHeader(children[0]!, author) ||
      isIgCaptionHeader(children[0]!.textContent || "", author))
  ) {
    return {
      text: children
        .slice(1)
        .map((child) => textWithLineBreaks(child as HTMLElement))
        .join("\n"),
      hasHeader: true,
    };
  }
  const flat = normalizeWhitespace(node.textContent || "");
  // Fallback for a flattened header: strip only when the text begins with an
  // author name, optional badges, and a time token (never a real caption).
  const names = Array.from(
    new Set(
      [author.name, author.handle]
        .map((name) => normalizeWhitespace(name ?? "").replace(/^@/, ""))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)
        .map(escapeRegExpText),
    ),
  );
  if (names.length > 0) {
    const leading = new RegExp(
      `^(?:${names.join("|")})\\s*(?:Verified)?\\s*(?:Edited)?\\s*(?:[•·]\\s*)?${IG_TIME_TOKEN}\\s*`,
      "i",
    );
    if (leading.test(flat)) {
      return { text: flat.replace(leading, ""), hasHeader: true };
    }
  }
  return { text: node.textContent || "", hasHeader: false };
}

function textWithLineBreaks(node: HTMLElement): string {
  const tc = node.textContent || "";
  try {
    const it = node.innerText;
    // innerText respects block/newline boundaries; textContent glues separate
    // caption lines (e.g. "<M/D/YYYY>" + "#example"). Use innerText when it
    // is not a truncated preview and at least as long as textContent.
    if (typeof it === "string" && it.length >= tc.length && !/(?:…|\.{3})\s*more\s*$/i.test(it.trim())) {
      return it;
    }
  } catch {
    // Engines without innerText: fall through.
  }
  return tc;
}

/**
 * The soundtrack credit is metadata, never the caption. On feed cards it can
 * be flattened to "<artist/handle>•Original audio" (e.g. "example.creator•
 * Original audio"), so a bare "Original audio" check is not enough.
 */
const IG_AUDIO_CREDIT_TEXT = /^(?:.*[•·]\s*)?original audio$/i;

function isIgAudioCreditText(text: string): boolean {
  return IG_AUDIO_CREDIT_TEXT.test(normalizeWhitespace(text));
}

/**
 * The soundtrack credit ("Original audio") is a dir="auto" block wrapping a
 * link to `/reels/audio/<id>/`. It is metadata, never the caption.
 */
function isIgAudioCredit(node: HTMLElement): boolean {
  if (node.closest('a[href*="/reels/audio/"]')) return true;
  if (node.querySelector('a[href*="/reels/audio/"]')) return true;
  return isIgAudioCreditText(node.textContent || "");
}

/**
 * A collab byline ("authorA and authorB") is a `dir="auto"` block that only
 * links two or more profiles and joins their names with "and"/","; it is not
 * the caption (the caption often sits right next to it and is much shorter).
 */
function isIgCollabByline(node: HTMLElement): boolean {
  const anchors = Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(
    (anchor) => igProfileHandle(anchor) !== null,
  );
  if (anchors.length < 2) return false;
  const names = anchors
    .map((anchor) => normalizeWhitespace(anchor.textContent || "").toLowerCase())
    .filter(Boolean);
  if (names.length < 2) return false;
  let rest = normalizeWhitespace(node.textContent || "").toLowerCase();
  for (const name of names) rest = rest.split(name).join(" ");
  rest = rest.replace(/\b(?:and|with)\b|[,、&]/gi, " ").replace(/\s+/g, "");
  return rest.length === 0;
}

const IG_AUDIO_PATH = /^\/reels?\/audio\/[A-Za-z0-9_-]+\/?$/i;
const IG_AUDIO_MAX_LENGTH = 120;
const IG_COAUTHORS_MAX = 5;
const IG_COAUTHOR_NAME_MAX = 64;

/**
 * A reel's soundtrack credit is the `/reels/audio/<id>/` link: "Original
 * audio", "Example Artist•Identify" or "example.creator•Original audio" on a
 * caption-less card. Read the anchor's own text (never the surrounding
 * "Suggested for you" chrome), split the bullet the DOM glues together, and
 * drop over-long credits (validation caps `audio` at 120 chars).
 */
function igAudio(element: HTMLElement): string | undefined {
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (!owns(element, anchor)) continue;
    if (insideComment(anchor)) continue;
    let url: URL;
    try {
      url = new URL(anchor.getAttribute("href") ?? "", IG_ORIGIN);
    } catch {
      continue;
    }
    if (!/(?:^|\.)instagram\.com$/i.test(url.hostname)) continue;
    if (!IG_AUDIO_PATH.test(url.pathname)) continue;
    const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "")
      .replace(/\s*([•·])\s*/g, " • ")
      .trim();
    if (!text || text.length > IG_AUDIO_MAX_LENGTH) continue;
    return text;
  }
  return undefined;
}

/**
 * Collab posts name the other authors in the compact byline header
 * ("example1andexample2•5 w": two /handle/ links joined by
 * "and"). The header block is the nearest ancestor of the author link that
 * also holds the post's own permalink/time link, so profile links elsewhere
 * in the card (likes, suggestions, comments) can never become co-authors.
 */
function igCoauthors(element: HTMLElement, author: Author, code: string | null): string[] {
  const own = audienceHandle(author.handle);
  if (!own || !code) return [];
  const anchors = Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(
    (anchor) => owns(element, anchor) && !insideComment(anchor),
  );
  const authorAnchor = anchors.find(
    (anchor) => audienceHandle(igProfileHandle(anchor)?.handle) === own,
  );
  if (!authorAnchor) return [];
  const postAnchors = anchors.filter((anchor) => parseIgAnchor(anchor)?.code === code);
  const timeAnchor =
    postAnchors.find((anchor) => anchor.querySelector("time[datetime]") !== null) ??
    // Some feed layouts put the relative time beside the permalink anchor
    // instead of inside it. The anchor's own "1w"/"2 d" label still identifies
    // the post's time link (never a caption hashtag or unrelated /p/ link).
    postAnchors.find((anchor) =>
      new RegExp(`^${IG_TIME_TOKEN}$`, "i").test(
        normalizeWhitespace(anchor.innerText || anchor.textContent || ""),
      ),
    );
  if (!timeAnchor) return [];
  let container: HTMLElement | null = null;
  for (let node: HTMLElement | null = authorAnchor; node && node !== element; node = node.parentElement) {
    if (node.contains(timeAnchor)) {
      container = node;
      break;
    }
  }
  if (!container) return [];
  // Only a byline joined by a connector ("A and B", "A & B", "A, B") is a
  // collab. The block must lead with the author ("Liked by ..." blocks in the
  // same header are not a byline). Strip the profile-link names and look at
  // what is left.
  const flat = normalizeWhitespace(igTextWithoutVerifiedBadges(container)).toLowerCase();
  const leads = [igTextWithoutVerifiedBadges(authorAnchor), author.name, author.handle ?? ""]
    .map((name) => normalizeWhitespace(name).toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  if (!leads.some((lead) => flat.startsWith(lead))) return [];
  const names = Array.from(container.querySelectorAll<HTMLAnchorElement>("a[href]"))
    .filter((anchor) => igProfileHandle(anchor) !== null)
    .map((anchor) => normalizeWhitespace(igTextWithoutVerifiedBadges(anchor)).toLowerCase())
    .filter(Boolean);
  let rest = flat;
  for (const name of names.sort((a, b) => b.length - a.length)) {
    rest = rest.split(name).join(" ");
  }
  if (
    !/\b(?:and|with|und|et|y|e|en|con|com|i|ve|ile|z|oraz|dan|và|și|si|και|καί|och|og|ja)\b|&|[,、，]|和|與|与|と|및|과|와/u.test(
      rest,
    )
  ) return [];
  const out: string[] = [];
  const seen = new Set<string>([own]);
  for (const anchor of anchors) {
    if (!container.contains(anchor)) continue;
    if (anchor === authorAnchor) continue;
    const handle = igProfileHandle(anchor)?.handle?.trim();
    if (!handle) continue;
    const key = handle.toLowerCase();
    if (seen.has(key)) continue;
    if (handle.length > IG_COAUTHOR_NAME_MAX) continue;
    // The text between the author link and this link may only be a byline
    // connector (and other co-author links it joins). A time link, "Liked by"
    // prose or any other chrome in between rules the pair out.
    if (!(authorAnchor.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      continue;
    }
    const range = element.ownerDocument.createRange();
    range.setStartAfter(authorAnchor);
    range.setEndBefore(anchor);
    let between = normalizeWhitespace(igTextWithoutVerifiedBadges(range.cloneContents())).toLowerCase();
    for (const name of names) between = between.split(name).join(" ");
    between = between
      .replace(/\b(?:and|with)\b/gi, " ")
      .replace(/[&,、•·]/g, " ")
      .replace(/\s+/g, "");
    if (between !== "") continue;
    seen.add(key);
    out.push(handle);
    if (out.length >= IG_COAUTHORS_MAX) break;
  }
  return out;
}

function igCaption(element: HTMLElement, author: Author): { text: string; node: HTMLElement | null } {
  const candidates: Array<{ text: string; node: HTMLElement }> = [];
  const push = (raw: string, node: HTMLElement) => {
    const text = cleanIgCaption(raw);
    if (text.length < 2) return;
    if (isIgChromeText(text)) return;
    if (isIgAudioCreditText(text)) return;
    if (text.toLowerCase() === author.name.toLowerCase()) return;
    if (IG_COUNT_ONLY.test(text)) return;
    // A bare relative timestamp ("6 h", "5 w") belongs to the post header,
    // not to the caption.
    if (new RegExp(`^${IG_TIME_TOKEN}$`, "i").test(text)) return;
    if (IG_TRAILING_CHROME.test(text)) return;
    // Social-proof and collab bylines are not captions. Detail pages can
    // surface "Liked by <user> and N others" as a dir=auto block; the collab
    // header is "<author> and N others".
    if (/^Liked by\b/i.test(text)) return;
    if (/^[^\n]{1,80}\s+and\s+\d[\d.,]*\s+others?$/i.test(text)) return;
    if (/^More posts from\b/i.test(text)) return;
    if (/^Suggested for you/i.test(text)) return;
    candidates.push({ text, node });
  };

  // The caption is the h1. Read textContent (the full caption; innerText is the
  // visible "… more" preview) and skip any h1 that belongs to a comment.
  for (const heading of Array.from(element.querySelectorAll<HTMLElement>("h1"))) {
    if (!owns(element, heading)) continue;
    if (insideComment(heading)) continue;
    push(textWithLineBreaks(heading), heading);
  }
  // No h1 (some detail layouts): real captions are dir="auto" blocks; comments,
  // empty states, counts and nav chrome are filtered out.
  if (candidates.length === 0) {
    const withHeader: Array<{ text: string; node: HTMLElement }> = [];
    const plain: Array<{ text: string; node: HTMLElement }> = [];
    for (const node of Array.from(element.querySelectorAll<HTMLElement>('[dir="auto"]'))) {
      if (!owns(element, node)) continue;
      if (node.closest("header, nav, h1")) continue;
      if (insideComment(node)) continue;
      // Author/co-author names are dir="auto" spans inside profile anchors;
      // they are not caption candidates.
      if (node.closest("a[href]")) continue;
      if (isIgAudioCredit(node)) continue;
      if (isIgCollabByline(node)) continue;
      const body = igCaptionBody(node, author);
      if (body.hasHeader) withHeader.push({ text: body.text, node });
      else plain.push({ text: body.text, node });
    }
    // A structured header/caption wrapper is unambiguous: prefer it over any
    // other dir=auto block (comment text, "Liked by…", hover cards, etc.).
    for (const item of withHeader.length > 0 ? withHeader : plain) push(item.text, item.node);
  }
  if (candidates.length > 0) {
    const best = [...candidates].sort((a, b) => b.text.length - a.text.length)[0]!;
    return { text: best.text, node: best.node };
  }

  // Last resort for image-only posts: filter the card's flattened text.
  let fallback = cleanIgCaption(genericText(element, author.name));
  // The flattened pane still carries chrome lines: the sound credit
  // ("example.creator•Original audio") and "More posts from …" on a detail
  // drawer, the "Suggested for you" lead on a feed card. None is a caption.
  fallback = fallback
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !isIgAudioCreditText(line) &&
        !/^More posts from\b/i.test(line) &&
        !/^Suggested for you/i.test(line),
    )
    .join("\n")
    .trim();
  if (!fallback) {
    // Sparse cards (e.g. a bare <span>reel</span>) are not picked up
    // by genericText's block selectors; accept a short non-chrome card text.
    const cleaned = cleanIgCaption(normalizeWhitespace(element.innerText || element.textContent || ""));
    if (
      cleaned.length > 1 &&
      cleaned.length <= 80 &&
      !isIgChromeText(cleaned) &&
      !/^Suggested for you/i.test(cleaned)
    ) {
      fallback = cleaned;
    }
  }
  // Explore grid photos put the caption in the thumbnail's alt text; the tile
  // has no caption node and an empty innerText.
  if (igTileGridPath(location.pathname)) {
    let altCaption = "";
    for (const image of Array.from(element.querySelectorAll<HTMLImageElement>("img[alt]"))) {
      if (!owns(element, image)) continue;
      const alt = cleanIgCaption(image.getAttribute("alt") ?? "");
      // Tile thumbnails also carry the platform's auto-generated alt text
      // ("Photo by … on …", "May be an image of …"). That is not the caption.
      if (isPlatformGeneratedAlt(alt)) continue;
      if (alt.length > altCaption.length) altCaption = alt;
    }
    if (altCaption.length > fallback.length) fallback = altCaption;
  }
  return {
    text:
      fallback.length > 1 && !isIgChromeText(fallback) && !isIgAudioCreditText(fallback)
        ? fallback
        : "",
    node: null,
  };
}


export { cleanIgCaption, isIgChromeText, escapeRegExpText, IG_TIME_TOKEN, isIgCaptionHeader, igCaptionBody, textWithLineBreaks, IG_AUDIO_CREDIT_TEXT, isIgAudioCreditText, isIgAudioCredit, isIgCollabByline, IG_AUDIO_PATH, IG_AUDIO_MAX_LENGTH, IG_COAUTHORS_MAX, IG_COAUTHOR_NAME_MAX, igAudio, igCoauthors, igCaption };
