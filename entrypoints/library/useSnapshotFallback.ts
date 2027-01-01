import { useCallback, useEffect, useRef, useState } from "react";
import { getSnapshot } from "@/lib/db";

export interface SnapshotFallback {
  /** Object URL of the locally stored frame, once loaded. */
  src: string | null;
  /** Start loading the local frame (call from the remote <img> onError). */
  load: () => void;
  /** The snapshot key was requested but no usable blob exists. */
  failed: boolean;
}

/**
 * Lazy local-frame fallback for list thumbnails.
 *
 * The drawer already falls back to `getSnapshot()` when a remote image fails.
 * A Stories record's media URL is an HTML page URL, so its list thumbnail
 * showed "Couldn't load" until the post was opened. Only called after the
 * remote <img> errors (or from an explicit onError), so ordinary rows and
 * cards pay nothing. The object URL is revoked when the cover key changes or
 * the row unmounts.
 */
export function useSnapshotFallback(key: string | undefined): SnapshotFallback {
  const [state, setState] = useState<{ key: string; src?: string; failed?: boolean } | null>(null);
  const urlRef = useRef<string | null>(null);
  const requestedRef = useRef<string | null>(null);

  const load = useCallback(() => {
    if (!key) return;
    if (requestedRef.current === key) return;
    requestedRef.current = key;
    void getSnapshot(key)
      .then((record) => {
        if (requestedRef.current !== key) return;
        if (!record || !(record.bytes instanceof Blob)) throw new Error("snapshot not available");
        const url = URL.createObjectURL(record.bytes);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = url;
        setState({ key, src: url });
      })
      .catch(() => {
        if (requestedRef.current === key) setState({ key, failed: true });
      });
  }, [key]);

  // A different cover/post: drop the previous fallback.
  useEffect(() => {
    requestedRef.current = null;
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setState(null);
  }, [key]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
      requestedRef.current = null;
    },
    [],
  );

  if (!state || state.key !== key) return { src: null, load, failed: false };
  return { src: state.src ?? null, load, failed: Boolean(state.failed) };
}
