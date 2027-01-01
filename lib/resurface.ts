/**
 * "Resurfaced" — old posts worth another look.
 *
 * Shared by the library digest and the popup so both pick the same handful of
 * posts for a given local day. Pure (no IndexedDB access here); lib/db.ts has
 * `getResurfacedPosts` for the same ranking without loading the archive.
 */
import { dayKey } from "./search";
import type { CapturedPost } from "./types";

/** How old a post must be before it can resurface. */
export const RESURFACE_AFTER_DAYS = 30;

export function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Five posts older than 30 days, deterministic for the current local day. */
export function resurfacedPosts(posts: CapturedPost[], now = Date.now(), count = 5): CapturedPost[] {
  const cutoff = now - RESURFACE_AFTER_DAYS * 86_400_000;
  const older = posts.filter((post) => post.capturedAt < cutoff);
  const seed = dayKey(now);
  return [...older]
    .sort((a, b) => fnv1a(`${a.id}|${seed}`) - fnv1a(`${b.id}|${seed}`))
    .slice(0, count);
}
