import type { PostDraft } from "../../../../types";
import type { ItemDiscoveryOptions } from "../../../adapter";
import { enrichIgTile, extractIgCard } from "../card";
import { exploreTiles, igTileGridPath } from "../explore";
import { discoverGridItems, isGridItem } from "./grid";
import type { IgPage } from "./types";

const EXPLORE_PATH = /^\/explore(?:\/|$)/i;

/** instagram.profile — a handle's profile grid ("/<username>/"). */
export function extractProfileTile(element: HTMLElement): PostDraft | null {
  const owner = igProfileOwner(location.pathname);
  const pageAuthor = owner
    ? { name: owner, handle: owner, url: `https://www.instagram.com/${owner}/` }
    : undefined;
  return extractIgCard(element, { tile: element.matches("a[href]"), pageAuthor });
}

export function findProfileItems(root: ParentNode): HTMLElement[] {
  return discoverProfileItems(root).items;
}

export function discoverProfileItems(root: ParentNode, options: ItemDiscoveryOptions = {}) {
  return discoverGridItems(root, exploreTiles, options);
}

/**
 * The single path segment of a profile URL. `isProfilePath` already rejects
 * reserved segments, so matching the path here is enough to know the owner.
 */
function igProfileOwner(pathname: string): string | null {
  const match = /^\/([^/]+)\/?$/.exec(pathname);
  const handle = match?.[1] ?? "";
  return /^[A-Za-z0-9._]{2,30}$/.test(handle) ? handle : null;
}

/**
 * A profile grid belongs to the account named in the URL. The embed page is
 * only the fast path for richer metadata (full name, counts, poster): a fast
 * scroll can run into Instagram's embed throttling, which leaves tiles with
 * author "Unknown" even though the profile owner is right there in the path.
 * Keep the owner as a fallback so a failed embed never loses the author.
 */
export async function enrichProfileTile(
  draft: PostDraft,
  element: HTMLElement,
): Promise<PostDraft | null> {
  const handle = igProfileOwner(location.pathname);
  // The owner is already on the draft synchronously. Owned tiles keep the
  // existing embed enrichment (which can add stats/caption/poster); tiles
  // whose visible author is someone else must not be re-attributed by an embed.
  const ownedTile =
    draft.author.name === "Unknown" ||
    (Boolean(handle) && draft.author.handle?.toLowerCase() === handle?.toLowerCase());
  const enriched = await enrichIgTile(draft, element, {
    allowKnownAuthor: ownedTile,
  });
  if (enriched) return enriched;
  if (!handle || draft.author.name !== "Unknown") return null;
  return {
    ...draft,
    author: {
      ...draft.author,
      name: handle,
      handle,
      url: `https://www.instagram.com/${handle}/`,
    },
    context: { ...draft.context, sourceName: handle },
  };
}

/**
 * The profile grid shares the tile-grid router with Explore and Saved; these
 * two prefixes are their pages (checked first) and are excluded here so the
 * matchers stay disjoint.
 */
function isProfilePath(pathname: string): boolean {
  return igTileGridPath(pathname) && !EXPLORE_PATH.test(pathname) && !pathname.startsWith("/saved");
}

export const instagramProfilePage: IgPage = {
  id: "instagram.profile",
  type: "profile",
  surface: "profile",
  matches: isProfilePath,
  findItems: findProfileItems,
  discoverItems: discoverProfileItems,
  isItem: isGridItem,
  extract: extractProfileTile,
  enrich: enrichProfileTile,
};
