import {
  authorIdFromHref,
  buildDraft,
  mediaFor,
  parseCompactCount,
  pickAuthor,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { isYoutubeLogoPlaceholder } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { channelRootFromUrl, channelTabLabelFromUrl } from "./cards";

function watchAuthor(element: HTMLElement) {
  // Scope to the owner block: links elsewhere on the watch page can point at
  // a channel's /videos tab and carry the tab label ("Videos") instead of the
  // channel's own name.
  const scope =
    element.querySelector<HTMLElement>("#owner") ??
    element.querySelector<HTMLElement>("ytd-video-owner-renderer") ??
    element;
  const author = pickAuthor(scope, "youtube", [
    "ytd-channel-name a",
    "#owner #channel-name a",
    "#channel-name a",
    'a[href^="/@"]',
    'a[href^="/channel/"]',
    'a[href^="/c/"]',
    'a[href^="/user/"]',
  ]);
  const next: Author = { ...author };
  const tab = channelTabLabelFromUrl(author.url);
  const root = channelRootFromUrl(author.url);
  if (root) next.url = root;
  else delete next.url;
  if (tab && next.name.trim().toLowerCase() === tab) next.name = "Unknown";
  return next;
}

function watchAuthorAvatar(element: HTMLElement): string | undefined {
  for (const selector of [
    "#owner #avatar img",
    "ytd-video-owner-renderer #avatar img",
    "#owner #avatar-link img",
    "#owner img#img",
    "ytd-video-owner-renderer img",
  ]) {
    for (const image of Array.from(element.querySelectorAll<HTMLImageElement>(selector))) {
      const raw = image.currentSrc || image.src || image.getAttribute("src") || "";
      const url = usableAvatarUrl(raw);
      if (url) return url;
    }
  }
  return undefined;
}

/**
 * A rendered badge inside the owner block is YouTube's verified-channel
 * checkmark. Every channel ships the badge host, but for a channel without a
 * badge it stays `hidden` and empty. Only a visible badge counts.
 */
function watchAuthorVerified(element: HTMLElement): boolean {
  const badges = element.querySelectorAll<HTMLElement>(
    "#owner ytd-badge-supported-renderer, #channel-name ytd-badge-supported-renderer, " +
      "ytd-video-owner-renderer ytd-badge-supported-renderer, #owner yt-badge-view-model, " +
      "ytd-video-owner-renderer yt-badge-view-model",
  );
  for (const badge of Array.from(badges)) {
    if (badge.hasAttribute("hidden")) continue;
    return true;
  }
  return false;
}


export { watchAuthor, watchAuthorAvatar, watchAuthorVerified };
