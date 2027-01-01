/**
 * Archive maintenance (roadmap 0.10).
 *
 * Two separate concerns with two honest answers:
 *
 *  - **Storage** — IndexedDB already reclaims pages from deleted records; there
 *    is no `VACUUM` to call. What the UI can do is *report* usage and ask the
 *    browser to keep the archive persistent, so eviction is not a surprise.
 *  - **Repair** — records from partial imports or a buggy adapter can carry
 *    stale flags (`hasMedia`), duplicate or invalid media
 *    URLs, over-long quote snapshots, and collections pointing at posts that no
 *    longer exist. Repairing those is real, measurable work.
 */

import { normalizeAuthorKey } from "./author";
import { canonicalFacebookUrl } from "./canonical";
import { isPlatformGeneratedAlt } from "./capture/alt-text";
import { normalizeWhitespace } from "./text";
import type { CapturedPost, MediaRef } from "./types";

export interface RepairReport {
  postsScanned: number;
  postsUpdated: number;
  profilesScanned: number;
  profilesUpdated: number;
  collectionEntriesRemoved: number;
  mediaEntriesRemoved: number;
  ms: number;
}

const MAX_MEDIA_PER_POST = 24;
const MAX_QUOTE_TEXT = 1_200;

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function cleanMedia(media: MediaRef[]): { media: MediaRef[]; removed: number } {
  const seen = new Set<string>();
  const out: MediaRef[] = [];
  let removed = 0;
  for (const item of media) {
    if (!item || !isHttpUrl(item.url) || seen.has(item.url)) {
      removed += 1;
      continue;
    }
    if (out.length >= MAX_MEDIA_PER_POST) {
      removed += 1;
      continue;
    }
    seen.add(item.url);
    out.push(item);
  }
  return { media: out, removed };
}

/**
 * Pure record repair. Returns the same object when nothing changed so the
 * caller can skip the write (and its notification).
 */
export function repairPostRecord(post: CapturedPost): { post: CapturedPost; changed: boolean; mediaRemoved: number } {
  let changed = false;
  let mediaRemoved = 0;

  const cleaned = cleanMedia(post.media ?? []);
  mediaRemoved += cleaned.removed;
  const media = cleaned.media;
  if (cleaned.removed > 0) changed = true;

  // Some captures stored Facebook/Instagram's automatic alt text
  // ("Photo by … on …", "May be an image of …") as the caption of an
  // image-only post. That is the platform describing the picture, not the
  // author's words: clear it. A story keeps its neutral "Story" label.
  let text = post.text;
  if (
    isPlatformGeneratedAlt(text) &&
    media.some((item) => normalizeWhitespace(item.alt ?? "") === normalizeWhitespace(text))
  ) {
    text = post.kind === "story" ? "Story" : "";
    changed = true;
  }

  let quoted = post.quoted ?? null;
  if (quoted) {
    const quotedMedia = cleanMedia(quoted.media ?? []);
    const text = (quoted.text ?? "").slice(0, MAX_QUOTE_TEXT);
    if (quotedMedia.removed > 0 || text !== quoted.text || quoted.media.length !== quotedMedia.media.length) {
      changed = true;
      mediaRemoved += quotedMedia.removed;
      quoted = { ...quoted, text, media: quotedMedia.media };
    }
  }

  const authorKey = post.authorKey || normalizeAuthorKey(post.author);
  if (authorKey !== post.authorKey) changed = true;

  const hasMedia = media.length > 0;
  if (post.hasMedia !== hasMedia) changed = true;

  // Some captures kept Facebook's signed URL, which stops reopening once its
  // token expires. Normalise only Facebook: XHS's signed xsec_token is needed
  // to reopen a post and must be preserved.
  let url = post.url;
  let shareUrl = post.shareUrl;
  if (post.platform === "facebook") {
    const nextUrl = canonicalFacebookUrl(post.url);
    if (nextUrl && nextUrl !== post.url) {
      url = nextUrl;
      changed = true;
    }
    const nextShareUrl = canonicalFacebookUrl(post.shareUrl);
    if (nextShareUrl && nextShareUrl !== post.shareUrl) {
      shareUrl = nextShareUrl;
      changed = true;
    }
  }

  if (!changed) return { post, changed: false, mediaRemoved: 0 };

  return {
    post: {
      ...post,
      url,
      shareUrl,
      text,
      media,
      quoted,
      authorKey,
      hasMedia,
    },
    changed: true,
    mediaRemoved,
  };
}

export interface StorageEstimateView {
  usageBytes: number;
  quotaBytes: number;
  /** null when the browser does not report persistence. */
  persisted: boolean | null;
  /** Roughly how many posts fit in the remaining quota at ~2.4 KB per post. */
  headroomPosts: number | null;
}

const BYTES_PER_POST_ESTIMATE = 2_400;

export async function readStorageEstimate(): Promise<StorageEstimateView | null> {
  const storage = globalThis.navigator?.storage;
  if (!storage?.estimate) return null;
  try {
    const { usage = 0, quota = 0 } = await storage.estimate();
    let persisted: boolean | null = null;
    if (storage.persisted) persisted = await storage.persisted().catch(() => null);
    const headroom = quota > usage ? Math.floor((quota - usage) / BYTES_PER_POST_ESTIMATE) : 0;
    return { usageBytes: usage, quotaBytes: quota, persisted, headroomPosts: headroom };
  } catch {
    return null;
  }
}

/** Ask the browser not to evict the archive. Returns the resulting state. */
export async function requestPersistentStorage(): Promise<boolean> {
  const storage = globalThis.navigator?.storage;
  if (!storage?.persist) return false;
  try {
    if (storage.persisted && (await storage.persisted())) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
