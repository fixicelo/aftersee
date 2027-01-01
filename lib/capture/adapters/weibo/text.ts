import {
  genericText,
  makeQuoted,
} from "../../adapter";
import { extractMedia } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import {
  TRANSLATED_FROM_RE,
  TRANSLATION_ARIA_RE,
  TRANSLATION_CONTROL_SUFFIX_RE,
  TRANSLATION_MARKER_RE,
} from "../../../ui-vocab";
import type { MediaRef, QuotedRef } from "../../../types";
import { PLAYER_CHROME_INLINE, PLAYER_CHROME_LINE, VIDEO_CHROME_LINE, WEIBO_UI_LINE, weiboStats } from "./stats";
import { mediaFilter } from "./media";
import { avatarOf, inNestedQuote, quotedPermalink, verifiedOf } from "./links";
import { dateTimeStampOf, labelOf, parseWeiboDate, timeTitleOf } from "./time";
import { topicsOf } from "./topics";

/**
 * Weibo hashes its class names; the repost block keeps a "quote" token. The
 * current-year desktop feed wraps the quoted status in `.retweet` or
 * `.wbpro-feed-reText` (neither matches the old quote-token selector), so the
 * quoted text and image were read as part of the outer post.
 */
const QUOTE_SELECTOR =
  '[class*="_quote"], [class*="quote_"], .wbpro-quote, blockquote, .retweet, [class*="wbpro-feed-reText"]';

/**
 * Weibo puts its translation control ("Translate content") in the same
 * `_text_` wrapper as the visible post copy. It is UI chrome, not post text.
 * `TRANSLATION_MARKER_RE` covers the shared "Translate"/"Show original"
 * labels; Weibo's longer "Translate content" wording is not in that list.
 */
const TRANSLATE_CONTENT_LABEL_RE = /^translate\s+(?:content|post|tweet|text)$/i;

const TRANSLATED_FROM_MAX = 40;

/**
 * "Translated from English" / "翻译自 英语" -> "English" / "英语". Only a
 * labelled source is treated as translation state; the bare "Translate
 * content" affordance is not proof that the visible body is translated.
 */
function translationSourceLabel(raw: string): string | undefined {
  const match = raw.match(TRANSLATED_FROM_RE);
  if (!match) return undefined;
  const label = normalizeWhitespace(match[1]!.replace(TRANSLATION_CONTROL_SUFFIX_RE, ""))
    .replace(/[\s:：·•\-–—.,]+$/, "");
  if (!label || label.length > TRANSLATED_FROM_MAX) return undefined;
  // Language names only: a wrapper's text may glue the first words of the
  // post onto the marker ("Translated from Chinese<...>"). Reject that.
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .()'’,-]*$/u.test(label)) return undefined;
  return label;
}

function isTranslationChromeText(raw: string): boolean {
  const text = normalizeWhitespace(raw);
  if (!text || text.length > 80) return false;
  return (
    TRANSLATION_MARKER_RE.test(text) ||
    TRANSLATE_CONTENT_LABEL_RE.test(text) ||
    translationSourceLabel(text) !== undefined
  );
}

/**
 * Source-language label Weibo prints beside a translated body. Prefer the
 * innermost (shortest) node because a wrapper may join the label and the
 * translated copy.
 */
function translatedFromLabel(element: HTMLElement, quoted: WeiboQuote | null): string | undefined {
  let best: string | undefined;
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("span, div, button, [aria-label]"))) {
    if (quoted?.node.contains(node) || inlineHidden(node)) continue;
    for (const raw of [
      normalizeWhitespace(node.textContent ?? ""),
      normalizeWhitespace(node.getAttribute("aria-label") ?? ""),
    ]) {
      if (!raw || raw.length > 80) continue;
      const label = translationSourceLabel(raw);
      if (!label) continue;
      if (!best || label.length < best.length) best = label;
    }
  }
  return best;
}

/**
 * A translation affordance is an interactive control, or (for Weibo's own
 * "Translate content" wording) a short element that is entirely that label.
 * A plain paragraph whose text happens to be "Translate" is not treated as
 * chrome: the shared label alone only counts on buttons/links.
 */
function isTranslationControl(node: HTMLElement): boolean {
  const label = normalizeWhitespace(node.getAttribute("aria-label") ?? node.getAttribute("title") ?? "");
  if (label && label.length <= 80 && TRANSLATION_ARIA_RE.test(label)) return true;
  const text = normalizeWhitespace(node.textContent ?? "");
  if (!text || text.length > 80) return false;
  if (TRANSLATE_CONTENT_LABEL_RE.test(text)) return true;
  return TRANSLATION_MARKER_RE.test(text) && node.matches("button, a, [role='button'], [role='link']");
}

function translationControlsIn(root: HTMLElement): HTMLElement[] {
  const found = Array.from(root.querySelectorAll<HTMLElement>("*")).filter(isTranslationControl);
  return found.filter((node) => !found.some((other) => other !== node && other.contains(node)));
}

function cleanWeiboText(raw: string): string {
  const lines = normalizeWhitespace(raw)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  while (lines.length > 0 && VIDEO_CHROME_LINE.test(lines[lines.length - 1]!)) lines.pop();
  let text = lines
    .map((line) => line.replace(PLAYER_CHROME_INLINE, "").trim())
    // A player hint can sit between real caption lines; it is never content.
    .filter(
      (line) =>
        line.length > 0 &&
        !PLAYER_CHROME_LINE.test(line) &&
        !WEIBO_UI_LINE.test(line) &&
        !isTranslationChromeText(line),
    )
    .join("\n");
  // The s.weibo.com control renders its icon as an <i class="wbicon">c</i>,
  // so the visible suffix is "展开c" / "收起d" rather than the bare word.
  text = text.replace(/\s*(?:\.{3}|…)+\s*(?:展开全文|展开|展開全文|展開|收起)[A-Za-z]?\s*$/g, "");
  text = text.replace(/\s*(?:展开全文|展开|展開全文|展開|收起)[A-Za-z]?\s*$/g, "");
  // Weibo's icon font renders private-use glyphs (U+E000–U+F8FF) for the
  // super-topic icon in front of links such as "Example topic". Chrome includes
  // them in innerText, but they are not text: drop the glyph and keep the
  // label that follows it.
  text = text.replace(/[\uE000-\uF8FF]/g, "");
  return text.trim();
}

/** True only when the visible body text is nothing but player/UI chrome. */
function isChromeOnlyBody(raw: string): boolean {
  const visible = normalizeWhitespace(raw);
  if (!visible) return false;
  return cleanWeiboText(visible).length === 0;
}

/** Hidden candidate nodes around a visible body: long-text twins, menus, etc. */
function hiddenTextNodes(element: HTMLElement, quoted: WeiboQuote | null): HTMLElement[] {
  return Array.from(
    element.querySelectorAll<HTMLElement>(
      '[hidden], [style*="display: none"], [style*="display:none"], [class*="full-text"], [class*="fullText"], [class*="long-text"], [class*="longText"]',
    ),
  ).filter((node) => {
    if (quoted?.node.contains(node)) return false;
    if (node !== element && node.querySelector(QUOTE_SELECTOR)) return false;
    // The video player ships hidden caption-settings dialogs full of
    // "Video Player is loading…" / "Text Color" UI copy. That is never post
    // text, even when the player lives inside the card being read.
    if (node.closest('[class*="mini-player"], [class*="video-js"], [class*="videoPlayer"], [class*="video-player"], [role="dialog"]')) {
      return false;
    }
    // A hidden dropdown is not a collapsed full-text twin. s.weibo.com keeps
    // its `fl_menu_right` (帮上头条 / 投诉 / 收藏 / 复制微博地址) display:none
    // inside the card; on an image-only result the empty visible caption would
    // otherwise be "expanded" into the menu labels.
    if (
      node.closest(
        '[node-type="fl_menu_right"], [action-type="fl_menu"], [role="menu"], [role="menuitem"], [role="listbox"]',
      )
    ) {
      return false;
    }
    return true;
  });
}

/** Some layouts keep the full long text in a hidden node next to the clamped one. */
function hiddenFullText(element: HTMLElement, quoted: WeiboQuote | null, visible: string): string | null {
  let best = "";
  for (const node of hiddenTextNodes(element, quoted)) {
    const text = cleanWeiboText(textWithoutIcons(node));
    if (text.length > visible.length + 5 && text.length <= 12_000 && text.length > best.length) best = text;
  }
  return best || null;
}

/**
 * When Weibo shows a labelled translation, the hidden twin is the ORIGINAL
 * source copy (not a clamped copy of the translation): the translation can be
 * longer than its source, so this does not require beating the visible length.
 * Only call this for an explicit "Translated from ..." label.
 */
function hiddenSourceText(element: HTMLElement, quoted: WeiboQuote | null, visible: string): string | undefined {
  let best = "";
  for (const node of hiddenTextNodes(element, quoted)) {
    const text = cleanWeiboText(textWithoutIcons(node));
    if (text.length <= 5 || text.length > 12_000) continue;
    if (text === visible) continue;
    if (text.length > best.length) best = text;
  }
  return best || undefined;
}

function quoteNodeOf(element: HTMLElement): HTMLElement | null {
  return Array.from(element.querySelectorAll<HTMLElement>(QUOTE_SELECTOR)).find((node) => node !== element) ?? null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The repost block prefixes the original text with "@original: ". */
function stripQuotePrefix(text: string, name: string): string {
  const value = text.replace(/^@/, "");
  if (!name || name === "Unknown") return value;
  return value.replace(new RegExp(`^${escapeRegExp(name)}\\s*[:：]\\s*`), "");
}

interface WeiboQuote {
  node: HTMLElement;
  ref: QuotedRef;
  media: MediaRef[];
  text: string;
}

/**
 * True when `candidate` sits inside a quote block *nested below* `root`.
 * `root` is itself the quote being read here, and its body text lives in a
 * `.wbpro-feed-reText` wrapper (which also matches QUOTE_SELECTOR). That
 * wrapper belongs to this quote, so it must not count as a nested quote;
 * otherwise every quoted body is filtered out.
 */
function inNestedQuoteBody(candidate: HTMLElement, root: HTMLElement): boolean {
  for (let current = candidate.parentElement; current && current !== root; current = current.parentElement) {
    const cls = current.getAttribute("class") ?? "";
    if (/wbpro-feed-reText/i.test(cls)) continue;
    if (current.matches(QUOTE_SELECTOR)) return true;
  }
  return false;
}

function quotedFrom(element: HTMLElement): WeiboQuote | null {
  const node = quoteNodeOf(element);
  if (!node) return null;

  const link = Array.from(node.querySelectorAll<HTMLAnchorElement>('a[href*="/u/"]')).find(
    (anchor) => normalizeWhitespace(anchor.textContent ?? "").length > 0,
  );
  const name = normalizeWhitespace(link?.textContent ?? "").replace(/^@+/, "");
  const uid = link?.href.match(/\/u\/(\d+)/)?.[1];
  const author = {
    name: name || "Unknown",
    handle: uid,
    url: uid ? `https://weibo.com/u/${uid}` : undefined,
    avatar: avatarOf(node),
    ...(verifiedOf(node, null) ? { verified: true } : {}),
  };

  const info = quotedPermalink(node);

  // The quote wrapper can be several nested containers (the current-year feed keeps
  // the "@author" line in the outer `_text_` wrapper and the real quote copy
  // in a leaf `_wbtext_`). Read the deepest body node, not the wrapper.
  const body = textBodyWithin(node, (candidate) => !inNestedQuoteBody(candidate, node));
  const rawText = cleanWeiboText(textWithoutIcons(body));
  const text = stripQuotePrefix(rawText, author.name);
  const media = mediaFilter(extractMedia(node, 6));
  const label = labelOf(node);
  const postedAt = parseWeiboDate(timeTitleOf(node)) ?? dateTimeStampOf(node) ?? parseWeiboDate(label);
  const stats = weiboStats(node, null);
  const topics = topicsOf(node, null);
  const translatedFrom = translatedFromLabel(node, null);
  return {
    node,
    ref: makeQuoted({
      platform: "weibo",
      externalId: info?.externalId,
      url: info?.canonicalUrl,
      author,
      text,
      media,
      postedAt,
      postedLabel: label,
      stats,
      topics,
      ...(translatedFrom
        ? { translatedFrom, sourceText: hiddenSourceText(node, null, text) }
        : {}),
    }),
    media,
    text,
  };
}

/**
 * Pick the actual body node among the text-bearing candidates below `root`.
 * The current-year desktop DOM nests `_wbtext_` inside `_text_`, which in turn sits
 * inside `.wbpro-feed-content` next to the video player chrome; the outer
 * wrappers also carry UI controls ("Translate content") and player copy, so
 * reading the first (outermost) match leaks all of that into the post text.
 * Prefer the deepest candidate that is not itself a wrapper around another
 * candidate.
 */
function textBodyWithin(
  root: HTMLElement,
  usable: (node: HTMLElement) => boolean,
): HTMLElement | undefined {
  const primary = Array.from(
    root.querySelectorAll<HTMLElement>(
      '[class*="_wbtext_"], [class*="_text_"], .wbpro-feed-content, .wbpro-quote-text, [class*="quoteText"], [node-type="feed_list_content"], [node-type="feed_list_content_full"]',
    ),
  ).filter(usable);
  const leaves = primary.filter((node) => !primary.some((other) => other !== node && node.contains(other)));
  const visible = leaves.find((node) => !inlineHidden(node));
  if (visible) return visible;
  if (leaves.length > 0) return leaves[0];
  return Array.from(root.querySelectorAll<HTMLElement>('[class*="Txt_wrap"]')).find(
    (node) => usable(node) && !inlineHidden(node),
  );
}

function bodyNodeOf(element: HTMLElement, quoted: WeiboQuote | null): HTMLElement | undefined {
  const usable = (node: HTMLElement): boolean =>
    !quoted?.node.contains(node) && !inNestedQuote(node, element);
  // s.weibo.com keeps the clamped preview (`feed_list_content`) and the full
  // copy (`feed_list_content_full`) as sibling <p>s, toggling inline
  // display:none on the one that is not showing. textBodyWithin() prefers the
  // visible leaf, so the hidden twin is not read twice.
  return textBodyWithin(element, usable);
}

/** True when `node` or one of its ancestors is hidden via HTML or inline CSS. */
function inlineHidden(node: HTMLElement): boolean {
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    if (current.hidden || current.getAttribute("aria-hidden") === "true") return true;
    if (/(?:^|;)\s*display\s*:\s*none\b/i.test(current.getAttribute("style") ?? "")) return true;
  }
  return false;
}

/**
 * Rendered text without Weibo's icon-font glyphs. `wbicon` <i> nodes render
 * letters such as the "L" link marker before a video link ("L…的微博视频");
 * innerText includes that glyph even though it is not post text. The clone is
 * only built when such an icon is present, so most bodies keep the exact
 * innerText/line-break behaviour. Text-only environments use textContent.
 */
function textWithoutIcons(node: HTMLElement | null | undefined): string {
  if (!node) return "";
  let source: HTMLElement = node;
  if (node.querySelector(".wbicon") || translationControlsIn(node).length > 0) {
    const copy = node.cloneNode(true) as HTMLElement;
    for (const icon of Array.from(copy.querySelectorAll(".wbicon"))) icon.remove();
    for (const control of translationControlsIn(copy)) control.remove();
    source = copy;
  }
  return normalizeWhitespace(source.innerText || source.textContent || "");
}

/** Raw visible body text (before chrome cleanup), for junk-shell detection. */
function visibleBodyOf(element: HTMLElement, quoted: WeiboQuote | null): string {
  return textWithoutIcons(bodyNodeOf(element, quoted));
}

/** Outer text only: the quoted block, when it is nested, must not be repeated. */
function textOf(element: HTMLElement, quoted: WeiboQuote | null): string {
  const body = bodyNodeOf(element, quoted);
  const visible = textWithoutIcons(body);
  // Prefer a full-text node when the page keeps one hidden in the DOM; the
  // visible body is often clamped with an "…展开" marker. A labelled
  // translation is the reader's body though; its hidden twin is sourceText.
  const full = body && !translatedFromLabel(element, quoted) ? hiddenFullText(element, quoted, visible) : null;
  // A body node that exists but is empty (an image-only post) means an empty
  // caption — not a missing body. genericText would then walk every
  // display:none dropdown in the card (s.weibo.com's fl_menu_right:
  // "帮上头条 / 投诉 / 收藏 / 复制微博地址") and store the menu labels as text.
  const raw = cleanWeiboText(full ?? (visible || (body ? "" : genericText(element, ""))));
  if (!quoted?.text) return raw;
  const quotedLines = new Set(quoted.text.split("\n").map((line) => normalizeWhitespace(line)));
  return raw
    .split("\n")
    .map((line) => normalizeWhitespace(line))
    .filter((line) => line && !quotedLines.has(line))
    .join("\n");
}


export { cleanWeiboText, isChromeOnlyBody, hiddenFullText, hiddenSourceText, translatedFromLabel, quoteNodeOf, escapeRegExp, stripQuotePrefix, quotedFrom, bodyNodeOf, inlineHidden, visibleBodyOf, textOf };
export type { WeiboQuote };
