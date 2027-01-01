/**
 * Whether a tab is something the reader is actually looking at.
 *
 * A document's `visibilityState` cannot answer this on its own: Chrome keeps
 * reporting "visible" (and `hasFocus() === true`) for tabs in an unfocused or
 * occluded window, so an idle YouTube tab would keep refreshing every card's
 * `lastSeenAt` and reading time forever. The browser process knows the real
 * state: only the active tab of a focused, non-minimized window is attended.
 */
export interface AttentionTab {
  active?: boolean;
  discarded?: boolean;
}

export interface AttentionWindow {
  focused?: boolean;
  state?: string;
}

export function isAttendedTab(
  tab: AttentionTab | undefined,
  window: AttentionWindow | undefined,
): boolean {
  return (
    tab?.active === true &&
    tab.discarded !== true &&
    window?.focused === true &&
    window.state !== "minimized"
  );
}
