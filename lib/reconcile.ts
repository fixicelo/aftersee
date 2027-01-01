/**
 * Content identity for reconciling a Facebook post that was stored under a
 * content-derived id (a feed card with no permalink) with the same post later
 * captured under its canonical permalink (/photo/?fbid=…, /posts/…, /reel/…).
 *
 * The derived id hashes the card's author + caption + media, so a second
 * capture after the DOM exposes a (different shaped) permalink used to land
 * under a second id and show up as a duplicate record. Recomputing the derived
 * id from the canonical draft is brittle (lazy-loaded media, a caption that
 * grew after "See more" expanded, case/whitespace normalisation), so we
 * compare the content itself instead.
 *
 * Safety: this is only ever used between a canonical record and a derived
 * record of the same platform (never canonical↔canonical, never cross-author).
 * Two distinct posts from the same author are kept apart by comparing both the
 * caption and the media keys; a shared author alone is never enough.
 */
import { mediaDedupeKey } from "./media";
import { normalizeWhitespace, stripTruncation } from "./text";
import { authorIsKnown, authorsConflict, isPlaceholderAuthorName } from "./validate";
import type { Author, MediaRef } from "./types";

/** The fields that make up a post's content identity. */
export interface FacebookContent {
  author?: Author;
  text?: string;
  media?: MediaRef[];
  /**
   * Identity fields used only by `isFacebookDerivedIdentityTwin` (a strict
   * derived↔canonical rule). They are optional so callers that only have
   * content (the majority of the content-fingerprint call sites) keep working.
   */
  platform?: string;
  externalId?: string;
  url?: string | null;
  shareUrl?: string | null;
}

/** Text shorter than this cannot identify a post on its own. */
const MIN_TEXT_ONLY_LENGTH = 24;
/** A truncated caption must still carry this much of the full one. */
const MIN_TRUNCATED_PREFIX_LENGTH = 24;
/** A hard-cut caption (no ellipsis/"See more" marker) must be this long. */
const MIN_HARD_CUT_PREFIX_LENGTH = 40;
/** ...and the fuller capture must be at least this many times longer. */
const HARD_CUT_GROWTH_RATIO = 1.5;

function identityField(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/\s+/g, " ");
}

/**
 * Caption in a form that survives rendering differences: NFKC, lowercase,
 * whitespace collapsed, and Facebook's "… See more" affordance removed.
 */
function captionKey(text: string | null | undefined): string {
  const stripped = stripTruncation(normalizeWhitespace(text ?? ""));
  // `buildDraft` invents "Photo post" when a photo-first card has no caption.
  // It is an adapter placeholder, not user text, so treat it as no caption.
  if (/^photo post$/i.test(stripped)) return "";
  return stripped.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Caption stripped for prefix comparison: all whitespace and a trailing
 * ellipsis are dropped. Facebook tells us the same caption with a line break
 * ("…了\n這次…") before "See more" and as one run of text after expanding
 * ("…了這次…"), and a hard-cut caption ends in "..." without any affordance.
 * Comparing the raw `captionKey` values made both spellings look unrelated.
 */
function captionBasis(text: string | null | undefined): string {
  return captionKey(text)
    .replace(/\s+/g, "")
    .replace(/(?:…|\.{3})+$/, "");
}

function mediaKeys(media: MediaRef[] | undefined): Set<string> {
  const keys = new Set<string>();
  for (const item of media ?? []) {
    if (item?.url) keys.add(mediaDedupeKey(item.url));
  }
  return keys;
}

/** Does the raw caption visibly carry Facebook's truncation affordance? */
function looksTruncated(text: string | undefined): boolean {
  const raw = normalizeWhitespace(text ?? "").trim();
  if (!raw) return false;
  if (stripTruncation(raw) !== raw) return true;
  return /(?:…|\.{3})\s*$/.test(raw);
}

/**
 * Facebook sometimes clamps a long caption after a fixed pixel height without
 * leaving "… See more" or any ellipsis. The visible text still ends mid-clause
 * (not on sentence punctuation), and the fuller re-capture is much longer.
 * Used only for derived↔derived snapshots of the same author/card.
 */
function endsMidSentence(caption: string): boolean {
  return (
    caption.length >= MIN_HARD_CUT_PREFIX_LENGTH &&
    !/[.!?。！？…;；:：,，、"”’'」』）)\]】》〉]$/.test(caption)
  );
}

function sameMediaSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

/** Pathname of a Facebook permalink, or "" for a non-Facebook URL. */
function facebookPathname(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    const parsed = new URL(raw, "https://www.facebook.com");
    if (!/(^|\.)facebook\.com$/i.test(parsed.hostname)) return "";
    const path = parsed.pathname.replace(/\/+$/, "").toLowerCase();
    return path === "" ? "/" : path;
  } catch {
    return "";
  }
}

/**
 * Strict identity-based twin rule: is `derived` provably the same Facebook
 * record as `canonical`?
 *
 * This is the only place where a content-derived row may be folded into a
 * canonical one *without* a matching caption/media fingerprint, so it accepts
 * only an already-proved identity:
 *  (a) both are facebook;
 *  (b) the derived id embeds the canonical id (or its `-`-delimited tail, e.g.
 *      a Stories token: `~Uzpf…` ↔ `<owner>-Uzpf…`), OR the two records expose
 *      the exact same Facebook permalink pathname; and
 *  (c) the author display name is the same real name.
 *
 * Deliberately NOT accepted: a shared caption or poster alone, a same-titled
 * but differently-identified reel, or a comment-anchor `?comment_id=` link
 * that names another post can produce this mismatch:
 *   derived  `<derived-id>`      author handle `examplenews`       (slug)
 *   canonical `<post-id>`        author handle `<numeric-id>`    (numeric)
 * The ids differ (the canonical id is the reel's own id and shares no token
 * with the derived id), the derived row has no permalink, and a same name is not
 * enough on its own, so the two rows stay separate.
 * False merges are worse than duplicates.
 *
 * Asymmetric by design: `derived` must be the `~`-prefixed row.
 */
export function isFacebookDerivedIdentityTwin(
  derived: FacebookContent,
  canonical: FacebookContent,
): boolean {
  if (derived.platform !== "facebook" || canonical.platform !== "facebook") return false;
  const derivedId = identityField(derived.externalId);
  const canonicalId = identityField(canonical.externalId);
  if (!derivedId.startsWith("~") || derivedId.length < 2) return false;
  if (!canonicalId || canonicalId.startsWith("~")) return false;

  // (c) Same real display name. Handles are not compared: one capture may
  // expose a Page vanity slug and another its numeric profile id. The name is
  // a guard on top of (b), never identity on its own.
  const derivedName = identityField(derived.author?.name);
  if (!derivedName) return false;
  if (isPlaceholderAuthorName(derived.author?.name)) return false;
  if (isPlaceholderAuthorName(canonical.author?.name)) return false;
  if (derivedName !== identityField(canonical.author?.name)) return false;

  // (b1) The derived id embeds the canonical id, or the canonical id ends
  // with `-<derived token>` (Stories `<owner>-Uzpf…`).
  const token = derivedId.slice(1);
  if (token === canonicalId) return true;
  if (token.length >= 8 && canonicalId.endsWith(`-${token}`)) return true;

  // (b2) Or both rows point at the same Facebook permalink path.
  const derivedPaths = [facebookPathname(derived.url), facebookPathname(derived.shareUrl)].filter(Boolean);
  const canonicalPaths = new Set(
    [facebookPathname(canonical.url), facebookPathname(canonical.shareUrl)].filter(Boolean),
  );
  return derivedPaths.some((path) => path !== "/" && canonicalPaths.has(path));
}

/** True only when both authors are known and positively identify the same account. */
export function sameFacebookAuthor(a: Author | undefined, b: Author | undefined): boolean {
  if (!a || !b) return false;
  if (!authorIsKnown(a) || !authorIsKnown(b)) return false;
  // authorsConflict already rejects handle/id/name mismatches for known
  // authors, and on Facebook accepts the vanity-handle ↔ numeric-id pair of
  // one page (e.g. a page handle vs a numeric page id).
  if (authorsConflict(a, b, "facebook")) return false;
  const aHandle = identityField(a.handle);
  const bHandle = identityField(b.handle);
  if (aHandle && bHandle) return true;
  const aId = identityField(a.id);
  const bId = identityField(b.id);
  if (aId && bId) return aId === bId;
  // A placeholder name must not act as an identity key when one side lost its
  // handle/id. Two "Unknown" authors are not evidence of the same account.
  if (isPlaceholderAuthorName(a.name) || isPlaceholderAuthorName(b.name)) return false;
  return identityField(a.name) === identityField(b.name);
}

/**
 * Could these two Facebook capture payloads describe the same post?
 *
 * Requires the same known author, plus:
 *  - the same non-empty caption and at least one shared media key; or
 *  - a truncated-prefix caption and at least one shared media key; or
 *  - one side having no caption while both sides carry the same media set; or
 *  - no media on both sides and a long, identical caption.
 *
 * Distinct posts by the same author differ in caption or media and therefore
 * never match. Canonical↔canonical reconciliation is intentionally out of
 * scope: two different permalinks stay two records even if their content is
 * identical (a page re-posting the same text/photo is a distinct post).
 */
export function sameFacebookContent(a: FacebookContent, b: FacebookContent): boolean {
  // An identity-proved twin (see isFacebookDerivedIdentityTwin) matches even
  // when one capture has a different caption or a missing poster, e.g. a
  // Stories card `~Uzpf…` vs its canonical `<owner>-Uzpf…` row. This is
  // strictly narrower than content similarity and only ever derived↔canonical.
  if (isFacebookDerivedIdentityTwin(a, b) || isFacebookDerivedIdentityTwin(b, a)) return true;
  if (!sameFacebookAuthor(a.author, b.author)) return false;
  const aText = captionKey(a.text);
  const bText = captionKey(b.text);
  const aKeys = mediaKeys(a.media);
  const bKeys = mediaKeys(b.media);

  if (aKeys.size === 0 || bKeys.size === 0) {
    // A media post must not be folded into a text-only post (or vice versa).
    if (aKeys.size !== bKeys.size) return false;
    return aText.length >= MIN_TEXT_ONLY_LENGTH && aText === bText;
  }

  let shared = 0;
  for (const key of aKeys) if (bKeys.has(key)) shared += 1;
  if (shared === 0) return false;

  if (aText === bText) {
    // A non-empty identical caption plus shared media is a strong fingerprint.
    // With no caption at all, only the full media set identifies the post.
    return aText.length > 0 || sameMediaSet(aKeys, bKeys);
  }
  // Lazy rendering: one capture may hold only a caption's visible prefix, or
  // omit the caption entirely. Without matching captions the media must match
  // exactly, so two different caption-less posts by one author stay apart.
  if (!aText || !bText) return sameMediaSet(aKeys, bKeys);
  const aBasis = captionBasis(a.text);
  const bBasis = captionBasis(b.text);
  const shorter = Math.min(aBasis.length, bBasis.length);
  return (
    shorter >= MIN_TRUNCATED_PREFIX_LENGTH &&
    (aBasis.startsWith(bBasis) || bBasis.startsWith(aBasis))
  );
}

/**
 * Could `newer` be the same feed card as `older`, re-captured after its
 * content hash changed?
 *
 * A Facebook feed card without a permalink gets a content-derived id:
 * `derivedExternalId` hashes author + caption + the first three media
 * pathnames. The capture engine re-enqueues a card when its extracted content
 * changes (`draftSignature` includes text length and media count) — e.g.
 * images lazy-load after the first dwell sample, or a caption grows after
 * "See more". Because the hash input changed, the re-enqueue lands on a new
 * derived id and used to create a second record.
 *
 * This predicate is only true for a strict, growth-shaped version relation:
 *  - same known author;
 *  - media only grow: every old media key is still present (late-loaded media);
 *  - caption is unchanged and media grew, or the old caption is an exact
 *    prefix of the new one and the new one is strictly longer;
 *  - a non-empty old caption must be at least 24 characters, so a short
 *    caption that happens to prefix a later post's caption does not qualify;
 *  - at least one of caption/media strictly grew.
 *
 * Equal content would already hash to the same derived id, so the relation is
 * strict and antisymmetric: independent posts whose captions merely look alike
 * (or a page reposting the same picture with new copy) do not match.
 */
export function isFacebookDerivedGrowth(
  older: FacebookContent,
  newer: FacebookContent,
): boolean {
  if (!sameFacebookAuthor(older.author, newer.author)) return false;
  const oldText = captionKey(older.text);
  const newText = captionKey(newer.text);
  const oldBasis = captionBasis(older.text);
  const newBasis = captionBasis(newer.text);
  const oldKeys = mediaKeys(older.media);
  const newKeys = mediaKeys(newer.media);
  // Media may only be added, never replaced or dropped: a later distinct post
  // by the same author with different photos must not fold into this one.
  for (const key of oldKeys) if (!newKeys.has(key)) return false;
  const mediaGrew = newKeys.size > oldKeys.size;
  if (newText === oldText) return mediaGrew;
  const captionGrew =
    newBasis.length > oldBasis.length && newBasis.startsWith(oldBasis);
  if (!captionGrew) return false;
  if (oldBasis.length === 0) return true;
  // Non-empty prefix: require a specific, long-enough old caption. Short
  // captions are not evidence of the same post (and are not what "See more"
  // truncates in practice). A complete caption that a later same-author post
  // merely extends is a repost/update, not a lazy-loaded caption: accept the
  // prefix only when the earlier capture was visibly truncated or the media also
  // grew on the same capture.
  if (oldBasis.length < MIN_TEXT_ONLY_LENGTH) return false;
  if (mediaGrew || looksTruncated(older.text)) return true;
  // No explicit truncation marker: accept only a large growth of a caption
  // that visibly stopped mid-sentence. A complete caption that a later post
  // merely extends (e.g. "... schedule." → "... schedule. Updated ...") stays
  // two records.
  return (
    endsMidSentence(oldText) &&
    newBasis.length >= oldBasis.length * HARD_CUT_GROWTH_RATIO
  );
}
