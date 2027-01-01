/**
 * A Facebook feed card has no permalink, so it is stored under a
 * content-derived id. Opening the post (Comment / timestamp / permalink)
 * navigates to a canonical id. The canonical capture alone cannot always prove
 * it is the same post: a reel's landing page may show a different caption and
 * media than the feed card, and a dialog may render its own DOM after the feed
 * card already expanded to a new derived hash.
 *
 * Remember the derived record that the user explicitly activated, so the next
 * canonical Facebook capture can hand that exact id to the database. This is a
 * sessionStorage hint (one-shot, short-lived) so it survives both a SPA
 * pushState and a real page navigation in the same tab. It is never stored as
 * post metadata.
 */

const STORAGE_KEY = "aftersee:facebook:opened-from";
const MAX_AGE_MS = 30_000;

interface FacebookOpenedFromHint {
  externalId: string;
  at: number;
}

function defaultStore(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function rememberFacebookOpenedFrom(
  externalId: string,
  now = Date.now(),
  store: Storage | null = defaultStore(),
): void {
  if (!store || !externalId.startsWith("~")) return;
  try {
    const hint: FacebookOpenedFromHint = { externalId, at: now };
    store.setItem(STORAGE_KEY, JSON.stringify(hint));
  } catch {
    // Private mode / quota: the content still reconciles by caption + media.
  }
}

/** Read and consume the last opened derived id (one-shot hint). */
export function takeFacebookOpenedFrom(
  now = Date.now(),
  store: Storage | null = defaultStore(),
): string | undefined {
  if (!store) return undefined;
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    store.removeItem(STORAGE_KEY);
    const hint = JSON.parse(raw) as Partial<FacebookOpenedFromHint> | null;
    if (!hint || typeof hint.externalId !== "string" || !hint.externalId.startsWith("~")) {
      return undefined;
    }
    if (typeof hint.at !== "number" || now - hint.at < 0 || now - hint.at > MAX_AGE_MS) {
      return undefined;
    }
    return hint.externalId;
  } catch {
    return undefined;
  }
}

export function clearFacebookOpenedFrom(store: Storage | null = defaultStore()): void {
  try {
    store?.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
