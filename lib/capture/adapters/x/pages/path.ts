/** Trailing-slash-free pathname used by every X page matcher. */
export function xPath(url: URL): string {
  return url.pathname.replace(/\/+$/, "") || "/";
}

/**
 * Product routes that look like `/<handle>` but are not profile timelines.
 * Same list the card author-anchor reader (`primaryHandle`) already ignores.
 */
const RESERVED_PROFILE_PATHS = new Set([
  "home",
  "explore",
  "search",
  "notifications",
  "messages",
  "settings",
  "i",
  "compose",
  "login",
  "signup",
  "tos",
  "privacy",
]);

/**
 * The handle whose profile timeline this URL is — root profile, `/with_replies`,
 * `/media` or `/reposts` tab — or null when the URL is not a profile. Reserved
 * product routes (`/notifications`, `/messages`, ...) are not handles.
 */
export function xProfileHandle(url: URL): string | null {
  const match = xPath(url).match(/^\/([A-Za-z0-9_]+)(?:\/(?:with_replies|media|reposts))?$/);
  if (!match) return null;
  const handle = match[1]!;
  return RESERVED_PROFILE_PATHS.has(handle.toLowerCase()) ? null : handle;
}

/**
 * X's History hub (`/i/history`) shows its saved lists as `role="tab"` tabs.
 * The Likes tab is a link to `/i/history/likes`; the Bookmarks tab is a
 * JS-state button with no href. Exactly one tab carries `aria-selected="true"`,
 * so the selected tab's href separates the two lists without reading UI text.
 * A hub URL alone cannot say which list is showing; the caller passes the
 * document (or another root) to inspect.
 */
export function xHistoryLikesSelected(
  root: ParentNode | null = typeof document === "undefined" ? null : document,
): boolean {
  const selected = root?.querySelector('[role="tab"][aria-selected="true"]');
  const href = selected?.getAttribute("href");
  if (!href) return false;
  try {
    return xPath(new URL(href, "https://x.com")) === "/i/history/likes";
  } catch {
    return false;
  }
}
