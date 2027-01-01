import { useEffect, useRef } from "react";
import {
  libraryNavigationSignature,
  parseLibraryLocation,
  serializeLibraryLocation,
  type LibraryLocationState,
  type LibraryView,
  type ParsedLibraryLocation,
} from "@/lib/library-route";

export type LibraryLocationHandler = (location: ParsedLibraryLocation) => void;

/**
 * Keeps the library's React state and the address-bar fragment in sync.
 *
 * - The first render canonicalises the address into a hash route without
 *   adding a history entry.
 * - Filter edits replace the current entry; moving to another view, day,
 *   collection or post pushes one so Back retraces the user's steps.
 * - Closing a post overlay that was opened from the library calls
 *   `history.back()` instead of leaving a duplicate scroll position behind.
 * - Back/forward replays the URL back into React state through `onChange`.
 */
export function useLibraryLocation(
  state: LibraryLocationState,
  onChange: LibraryLocationHandler,
  getFallbackView: () => LibraryView,
): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const getFallbackViewRef = useRef(getFallbackView);
  getFallbackViewRef.current = getFallbackView;

  /** The last hash we wrote or observed; null until the first sync. */
  const lastHashRef = useRef<string | null>(null);
  const lastStateRef = useRef<LibraryLocationState | null>(null);
  const lastSignatureRef = useRef<string | null>(null);
  /** Hash of the entry a post overlay was pushed from, if it can be undone. */
  const pushedFromHashRef = useRef<string | null>(null);

  // URL → state: browser back/forward (and hash edits) land here.
  useEffect(() => {
    const restore = () => {
      const parsed = parseLibraryLocation(window.location.hash, {
        fallbackView: getFallbackViewRef.current(),
      });
      const nextHash = serializeLibraryLocation(parsed.state);
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, "", window.location.pathname + nextHash);
      }
      lastHashRef.current = nextHash;
      lastStateRef.current = parsed.state;
      lastSignatureRef.current = libraryNavigationSignature(parsed.state);
      pushedFromHashRef.current = null;
      onChangeRef.current(parsed);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  // state → URL.
  useEffect(() => {
    const nextHash = serializeLibraryLocation(state);
    const nextSignature = libraryNavigationSignature(state);
    const previousHash = lastHashRef.current;

    if (previousHash === null) {
      // The state came from parseLibraryLocation on mount. Normalise the raw
      // address without adding a history entry.
      lastHashRef.current = nextHash;
      lastStateRef.current = state;
      lastSignatureRef.current = nextSignature;
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, "", window.location.pathname + nextHash);
      }
      return;
    }

    const previousState = lastStateRef.current;
    const previousSignature = lastSignatureRef.current;
    lastHashRef.current = nextHash;
    lastStateRef.current = state;
    lastSignatureRef.current = nextSignature;

    if (window.location.hash === nextHash) return;

    const nextUrl = window.location.pathname + nextHash;
    const closingPost = previousState?.postId !== null && state.postId === null;

    if (closingPost && pushedFromHashRef.current === nextHash) {
      // Undo the push that opened the post, rather than leaving a duplicate
      // history entry that would make Back look like it did nothing.
      pushedFromHashRef.current = null;
      window.history.back();
      return;
    }

    if (!closingPost && previousSignature !== nextSignature) {
      pushedFromHashRef.current =
        state.postId !== null && previousState?.postId === null ? previousHash : null;
      window.history.pushState(null, "", nextUrl);
    } else {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [state]);
}
