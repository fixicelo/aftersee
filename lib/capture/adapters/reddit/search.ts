import {
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMedia } from "../../../media";
import { normalizeWhitespace } from "../../../text";
import { removeSearchParams } from "../../../url";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { labelText, objectValue } from "./shared";
import { searchStats } from "./stats";
import { cleanSourceUrl, ownPermalink } from "./links";
import { searchPostedAt } from "./time";
import { cardTitle } from "./text";

/**
 * Search rows embed a faceplate tracking JSON blob that carries the same
 * facts the feed cards expose as attributes: post id, nsfw/spoiler flags,
 * the author profile and the subreddit.
 */
function searchTracking(element: HTMLElement): Record<string, unknown> | null {
  const nodes = [
    element,
    ...Array.from(element.querySelectorAll<HTMLElement>("[data-faceplate-tracking-context]")),
  ];
  let fallback: Record<string, unknown> | null = null;
  for (const node of nodes) {
    const raw = node.getAttribute("data-faceplate-tracking-context");
    if (!raw) continue;
    try {
      const parsed = objectValue(JSON.parse(raw));
      if (!parsed) continue;
      if (objectValue(parsed.profile) || objectValue(parsed.subreddit)) return parsed;
      fallback ??= parsed;
    } catch {
      // Malformed telemetry is not fatal; the caller still has DOM fallbacks.
    }
  }
  return fallback;
}

interface SearchIdentity {
  author?: Author;
  subreddit?: string;
  nsfw: boolean;
  spoiler: boolean;
  /** Full post title from the faceplate tracking JSON (DOM fallback only). */
  title?: string;
  /** `t3_`-stripped post id from the faceplate tracking JSON (DOM fallback only). */
  externalId?: string;
}

function searchIdentity(element: HTMLElement): SearchIdentity {
  const tracking = searchTracking(element);
  const profile = objectValue(tracking?.profile);
  const subreddit = objectValue(tracking?.subreddit);
  const post = objectValue(tracking?.post);
  const name = typeof profile?.name === "string" ? profile.name.trim() : "";
  const rawId = typeof profile?.id === "string" ? profile.id.trim() : "";
  const subName =
    typeof subreddit?.name === "string" ? subreddit.name.trim().replace(/^\/?r\//i, "") : "";
  const postId = typeof post?.id === "string" ? post.id.trim() : "";
  const externalId = /^t3_[A-Za-z0-9]+$/.test(postId) ? postId.slice(3) : "";
  const postTitle = typeof post?.title === "string" ? normalizeWhitespace(post.title) : "";
  return {
    author: name
      ? {
          name,
          handle: name,
          url: `https://www.reddit.com/user/${name}/`,
          id: /^t2_[A-Za-z0-9]+$/.test(rawId) ? rawId : undefined,
        }
      : undefined,
    subreddit: subName ? `r/${subName}` : undefined,
    nsfw: post?.nsfw === true,
    spoiler: post?.spoiler === true,
    title: postTitle || undefined,
    externalId: externalId || undefined,
  };
}

/** Search titles are line-clamped; only a trailing ellipsis can be detected. */
function isClippedTitle(title: string): boolean {
  return /(?:\.{3}|…)$/.test(title.trim());
}

/** Only the result thumbnail (a faceplate-img) is post media here. */
function searchMedia(element: HTMLElement): MediaRef[] {
  const out: MediaRef[] = [];
  const seen = new Set<string>();
  const nodes = Array.from(
    element.querySelectorAll<HTMLElement>(
      "[data-testid='search_post_thumbnail'], [data-testid='search_post_thumbnail'] img",
    ),
  );
  for (const node of nodes) {
    const img = node.matches("img") ? (node as HTMLImageElement) : node.querySelector<HTMLImageElement>("img");
    const raw = img?.getAttribute("src") ?? node.getAttribute("src") ?? node.getAttribute("data-src") ?? "";
    const url = safeHttpUrl(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const alt = labelText(img?.getAttribute("alt") ?? node.getAttribute("alt"));
    out.push({ url, kind: "image", alt: alt || undefined });
    if (out.length >= 6) break;
  }
  return out;
}

function searchResultDraft(element: HTMLElement, surface: Surface, here: URL): PostDraft | null {
  const identity = searchIdentity(element);
  const domTitle = cardTitle(element);
  const title = !domTitle || isClippedTitle(domTitle) ? (identity.title ?? domTitle) : domTitle;
  // The tracking post id is only a fallback for a row whose DOM has no usable
  // permalink; a machine attribute or anchor always wins.
  const trackingPermalink =
    identity.externalId && identity.subreddit
      ? parsePermalink(
          `https://www.reddit.com/${identity.subreddit}/comments/${identity.externalId}/`,
          "reddit",
        )
      : null;
  const permalink = ownPermalink(element) ?? trackingPermalink;
  if (!permalink && !title) return null;
  return buildDraft({
    platform: "reddit",
    element,
    permalink,
    author: identity.author ?? { name: "Unknown" },
    text: title,
    media: searchMedia(element),
    context: sourceContext(surface, identity.subreddit || undefined, cleanSourceUrl(here.href)),
    postedAt: searchPostedAt(element),
    postedLabel: null,
    stats: searchStats(element),
    edited: false,
    nsfw: identity.nsfw,
    spoiler: identity.spoiler,
  });
}

export { searchTracking, searchIdentity, searchMedia, searchResultDraft };
export type { SearchIdentity };
