import { parsePermalink } from "../../../../canonical";
import type { PostDraft } from "../../../../types";
import { facebookCardDraft } from "./card";

/**
 * facebook.watch — the Watch video page. Live <YYYY-MM-DD>:
 * `/watch/?v=<id>` redirects to `/examplenews/videos/<id>/`; both URL shapes are
 * the same single-video page and the contract surface is "reels".
 */
export function isFbWatchPage(pathname: string): boolean {
  if (pathname === "/watch" || pathname === "/watch/") return true;
  return /^\/(?:[^/]+\/)?videos\/\d+\/?$/.test(pathname);
}

/**
 * The Watch page is not a feed card: one player column (`[role="main"]`,
 * holding only the <video>) next to a sidebar with the author, caption and
 * stats. Comments are `role="article"` rows full of `[dir="auto"]` text and
 * `a[href*="/reel/..."][comment_id]` anchors, so sitting inside them would
 * capture a comment as the post. Take the smallest wrapper around the player
 * column (its parent, which also owns the sidebar) as the single item.
 */
export function fbWatchCard(root: ParentNode): HTMLElement | null {
  const mains: HTMLElement[] = [];
  if (root instanceof HTMLElement && root.matches('[role="main"]')) mains.push(root);
  mains.push(...Array.from(root.querySelectorAll<HTMLElement>('[role="main"]')));
  const main = mains.find((node) => node.querySelector("video")) ?? null;
  if (!main) return null;
  return main.parentElement ?? main;
}

export function fbWatchDraft(element: HTMLElement): PostDraft | null {
  // Unlike the Reels viewer, the Watch page keeps `reelViewer` off (action-bar
  // stats, video kind). Its address-bar URL is the video's canonical
  // permalink (`/watch/?v=<id>` or `/<page>/videos/<id>/`), so it is safe to
  // use directly: fbWatchCard() returns only the single video block and every
  // comment row is excluded from that block.
  return facebookCardDraft(element, {
    surface: "reels",
    selfPermalink: parsePermalink(location.href, "facebook"),
    watchCaption: true,
  });
}
