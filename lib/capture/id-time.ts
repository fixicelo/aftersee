/**
 * Language-independent post times derived from platform-native identifiers.
 *
 * These never depend on the UI language: a German, Korean or Arabic page
 * still yields a postedAt even though its relative-time label cannot be
 * matched by an English/Chinese text table.
 */

const X_SNOWFLAKE_EPOCH = 1288834974657n; // Twitter epoch: <ISO timestamp>
const IG_MEDIA_EPOCH = 1314220021721n; // Instagram epoch: <ISO timestamp>
const IG_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Sanity window: an id time must fall inside [2005, now + 1 day]. */
function plausibleTimestamp(at: number, now: number): boolean {
  return Number.isFinite(at) && at >= Date.UTC(2005, 0, 1) && at <= now + 24 * 60 * 60 * 1000;
}

/**
 * X/Twitter status ids are 64-bit snowflakes. The high 41 bits are the
 * creation time in milliseconds since the Twitter epoch.
 */
export function xSnowflakeTime(id: string | null | undefined, now = Date.now()): number | null {
  const value = (id ?? "").trim();
  if (!/^\d{15,20}$/.test(value)) return null;
  const at = Number((BigInt(value) >> 22n) + X_SNOWFLAKE_EPOCH);
  return plausibleTimestamp(at, now) ? at : null;
}

/**
 * Instagram media ids are exposed as a base64url shortcode in `/p/<code>/`.
 * Decoding it to a big int and shifting right 22 bits gives the creation
 * time in milliseconds since the Instagram epoch.
 */
export function instagramShortcodeTime(code: string | null | undefined, now = Date.now()): number | null {
  const value = (code ?? "").trim();
  if (!/^[A-Za-z0-9_-]{8,20}$/.test(value)) return null;
  let n = 0n;
  for (const ch of value) {
    const digit = IG_ALPHABET.indexOf(ch);
    if (digit < 0) return null;
    n = n * 64n + BigInt(digit);
  }
  const at = Number((n >> 22n) + IG_MEDIA_EPOCH);
  return plausibleTimestamp(at, now) ? at : null;
}
