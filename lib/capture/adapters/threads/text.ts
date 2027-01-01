import { normalizeWhitespace } from "../../../text";
import { cleanLangTag, profileHandleOf } from "./shared";

/** Drop the quoted post's lines from the outer author's own words. */
function ownLines(
  text: string,
  quotedText: string,
  quotedName?: string,
  drop: string[] = [],
): string {
  const quoted = new Set(
    quotedText
      .split("\n")
      .map((line) => normalizeWhitespace(line))
      .filter(Boolean),
  );
  // Count occurrences of the remaining chrome lines (own handle/name).
  const dropped = new Map<string, number>();
  for (const line of drop) {
    const key = normalizeWhitespace(line).toLowerCase();
    if (key) dropped.set(key, (dropped.get(key) ?? 0) + 1);
  }
  const name = quotedName?.trim();
  return text
    .split("\n")
    .map((line) => normalizeWhitespace(line))
    .filter((line) => {
      if (!line || quoted.has(line) || line === name) return false;
      const key = line.toLowerCase();
      const remaining = dropped.get(key) ?? 0;
      if (remaining > 0) {
        dropped.set(key, remaining - 1);
        return false;
      }
      return true;
    })
    .join("\n");
}

const TEXT_BLOCK_SELECTOR = 'span[dir="auto"], div[dir="auto"], h1, h2, p';
const TEXT_CHROME_SELECTOR =
  'a, button, [role="button"], [role="link"], time, script, style, svg, [aria-hidden="true"]';
const SPOILER_TEXT_SELECTOR = 'span[data-text-fragment="spoiler"]';
/** Threads hides spoiler paragraphs behind a role="button" wrapper; unlike the
 * other interactive chrome the text inside it is part of the author's caption. */
const CLAMPED_TEXT_SELECTOR = '[style*="-webkit-line-clamp"]';
/** True when `node` sits inside interactive/label chrome within `root`.
 * `root` itself is skipped so a quoted node with role=link can still be read.
 * `transparent` lists anchors that wrap the quoted caption itself: the live
 * quote card renders the quoted body inside an
 * `<a role="link" href="/@author/post/code">`, which is content there, not
 * chrome. */
function insideThreadsChrome(
  node: Element,
  root: HTMLElement,
  transparent: readonly Element[] = [],
): boolean {
  for (let current: Element | null = node; current && current !== root; current = current.parentElement) {
    if (transparent.includes(current)) continue;
    if (current.matches(TEXT_CHROME_SELECTOR) && !current.querySelector(SPOILER_TEXT_SELECTOR)) return true;
  }
  return false;
}

/**
 * Video/link-card overlays expose `span[dir=auto]` text ("example.creator",
 * "Instagram logo") that is not inside a link. For a caption paragraph the
 * nearest ancestor holding a `<video>` is the whole content block, which also
 * holds the caption itself. An overlay's nearest video ancestor is a media
 * subtree that does not contain the caption block.
 */
function isMediaOverlay(node: Element, root: HTMLElement, caption: Element | undefined): boolean {
  if (!caption) return false;
  for (let current = node.parentElement; current && current !== root; current = current.parentElement) {
    if (current.querySelector("video")) return !current.contains(caption);
  }
  return false;
}

function stripThreadsChrome(clone: HTMLElement): void {
  // Inline links ("example.app", "example.com/books…", "example.com/…")
  // are part of the caption. Unwrap them so their words survive; only chrome
  // outside the caption is removed wholesale below.
  for (const anchor of Array.from(clone.querySelectorAll<HTMLAnchorElement>("a"))) {
    if (anchor.closest('[aria-hidden="true"]')) continue;
    // Profile mentions are decoration, not body words. Leave those anchors
    // alone so the chrome removal below drops them wholesale.
    if (profileHandleOf(anchor) !== undefined) continue;
    anchor.replaceWith(...Array.from(anchor.childNodes));
  }
  for (const node of Array.from(clone.querySelectorAll(TEXT_CHROME_SELECTOR))) {
    if (node.querySelector(SPOILER_TEXT_SELECTOR)) continue;
    node.remove();
  }
  // Carousel counters ("1/2") are plain divs/spans with no ARIA role; drop any
  // non-leaf block whose entire text is a fraction (it holds no caption text).
  for (const node of Array.from(clone.querySelectorAll<HTMLElement>("*"))) {
    if (node.children.length === 0) continue;
    if (node.querySelector(TEXT_BLOCK_SELECTOR)) continue;
    if (/^\d+\/\d+$/.test((node.textContent ?? "").replace(/\s+/g, ""))) node.remove();
  }
}

function threadsBlockLines(node: HTMLElement): string[] {
  const clone = node.cloneNode(true) as HTMLElement;
  stripThreadsChrome(clone);
  return (clone.textContent ?? "")
    .split(/\n/)
    .map((line) => normalizeWhitespace(line))
    .filter(
      (line) =>
        line &&
        !/^translate$/i.test(line) &&
        // Threads shows this label on a quote-embed placeholder in its
        // "Quotes" sidebar cards; it is never the caption of the post.
        !/^quoted with a (?:post|photo|video|reel)$/i.test(line) &&
        // Reply-list chrome rendered inside the root post's article on a
        // permalink page ("No replies yet").
        !/^no replies yet$/i.test(line) &&
        !/^be the first (?:to reply|one to reply)$/i.test(line),
    );
}

/**
 * The post header (avatar/handle link, timestamp, an "Author" badge and a
 * line-clamped display name) can expose `span[dir=auto]` leaves that look like
 * caption paragraphs. Those leaves live in the header block: the child of the
 * header/caption split that owns the `<time>` element. The body is the last
 * candidate that still has text after chrome stripping, so use it as the
 * anchor and drop every candidate on the header side of that split.
 *
 * On a live permalink page the split can be the card root itself (the header
 * row is one child, the body block another); on a home card it is the content
 * column that holds both the header row and the paragraphs.
 */
function withoutHeaderChrome(root: HTMLElement, leaves: HTMLElement[]): HTMLElement[] {
  const time = root.querySelector("time");
  if (!time) return leaves;
  const withText = leaves.filter((leaf) => threadsBlockLines(leaf).length > 0);
  if (withText.length < 2) return leaves;
  const body = withText[withText.length - 1];
  let split: Element | null = null;
  for (let current = time.parentElement; current && root.contains(current); current = current.parentElement) {
    if (current.contains(body)) {
      split = current;
      break;
    }
  }
  if (!split) return leaves;
  let header: Element = time;
  while (header.parentElement && header.parentElement !== split) header = header.parentElement;
  if (header === split) return leaves;
  return leaves.filter((leaf) => !header.contains(leaf));
}

/**
 * Threads captions are `span[dir=auto]` paragraphs but the same selector also
 * matches topic chips, link-card titles, inline link anchors, the Translate
 * button and media-player overlay labels. Collect only the caption paragraphs
 * and keep numeric-only lines such as "123456": the shared text helper would
 * discard them as UI noise.
 */
function threadsCaptionLeaves(root: HTMLElement, transparent: readonly Element[] = []): HTMLElement[] {
  // `span[dir="ltr"] > span[style*="-webkit-line-clamp"]` carries the body of a
  // quote-preview card (it has no dir="auto"): include line-clamped spans too.
  const withoutChrome = Array.from(
    root.querySelectorAll<HTMLElement>(`${TEXT_BLOCK_SELECTOR}, ${CLAMPED_TEXT_SELECTOR}`),
  ).filter((node) => !insideThreadsChrome(node, root, transparent) && !node.querySelector("time"));
  const caption = withoutChrome[0];
  const candidates = withoutChrome.filter((node) => !isMediaOverlay(node, root, caption));
  const leaves = candidates.filter(
    (node) => !candidates.some((other) => other !== node && node.contains(other)),
  );
  return withoutHeaderChrome(root, leaves);
}

/** U+2800 BRAILLE PATTERN BLANK is used as a visible paragraph separator. */
const THREADS_SEPARATOR_LINE = /^\u2800+$/;

function rawThreadsText(root: HTMLElement, transparent: readonly Element[] = []): string {
  const leaves = threadsCaptionLeaves(root, transparent);
  const lines: string[] = [];
  const seenLeaves = new Set<string>();
  for (const node of leaves) {
    const blockLines = threadsBlockLines(node);
    if (blockLines.length === 0) continue;
    // A duplicated UI node must be dropped as a whole, including its
    // separator lines. Separator-only nodes are intentional caption
    // paragraphs (the same user can separate several paragraphs with U+2800),
    // so they are never treated as duplicate nodes.
    const hasText = blockLines.some((line) => !THREADS_SEPARATOR_LINE.test(line));
    const leafKey = blockLines.join("\n").toLowerCase();
    if (hasText && seenLeaves.has(leafKey)) continue;
    // Do not dedupe individual lines across caption leaves: a caption that
    // repeats itself ("HAHA", a refrain, a short line followed by a longer
    // paragraph containing it) is real content, not UI. Whole-leaf duplicates
    // are still dropped above.
    for (const line of blockLines) lines.push(line);
    if (hasText) seenLeaves.add(leafKey);
  }
  return normalizeWhitespace(lines.join("\n"));
}
/**
 * Threads only puts `lang` on caption blocks when the text is not in the
 * page's default language: six of the eleven saved zh-TW cards carry
 * `div[lang="zh-TW"]` around the caption, the five English cards carry no
 * `lang` at all. So read it only from a caption leaf that actually produced a
 * stored line — never from a quoted caption or from `<html lang>`.
 */
function threadsLang(
  element: HTMLElement,
  text: string,
  quote?: HTMLElement | null,
): string | undefined {
  const lineSet = new Set(
    text
      .split("\n")
      .map((line) => normalizeWhitespace(line))
      .filter(Boolean),
  );
  if (lineSet.size === 0) return undefined;
  for (const leaf of threadsCaptionLeaves(element)) {
    if (quote?.contains(leaf)) continue;
    const contributed = threadsBlockLines(leaf).some((line) => lineSet.has(normalizeWhitespace(line)));
    if (!contributed) continue;
    for (let current: Element | null = leaf; current && element.contains(current); current = current.parentElement) {
      const tag = cleanLangTag(current.getAttribute("lang"));
      if (tag) return tag;
    }
  }
  return undefined;
}

export { ownLines, TEXT_BLOCK_SELECTOR, TEXT_CHROME_SELECTOR, SPOILER_TEXT_SELECTOR, CLAMPED_TEXT_SELECTOR, insideThreadsChrome, isMediaOverlay, stripThreadsChrome, threadsBlockLines, threadsCaptionLeaves, THREADS_SEPARATOR_LINE, rawThreadsText, threadsLang };
