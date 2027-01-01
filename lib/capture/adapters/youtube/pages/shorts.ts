import type { PostDraft } from "../../../../types";
import { withPlayerAuthor } from "../cards";
import { playerLikeCount } from "../counts";
import { playerForVideo, playerViews, publishedAtOf } from "../player";
import { extractYoutubeCard } from "./card";

/**
 * Contract row `youtube.shorts` — the Shorts player, https://www.youtube.com/shorts/…
 *
 * The reel's own DOM has no publish date and only rounded counts, but the
 * inline `ytInitialPlayerResponse` that booted the Shorts player carries the
 * video's exact view count, like count, owner and publish date. Only use the
 * player whose videoId matches the reel being read.
 */
export function extractYoutubeShorts(element: HTMLElement): PostDraft | null {
  const draft = extractYoutubeCard(element, "shorts");
  if (!draft) return draft;
  const player = playerForVideo(element.ownerDocument, draft.externalId);
  if (!player) return draft;

  const author = withPlayerAuthor(draft.author, player);
  const postedAt = publishedAtOf(player, draft.postedLabel ?? null) ?? draft.postedAt;
  const views = playerViews(player);
  // A player exact count only refines a displayed like label, never invents
  // a reaction count the page's action controls did not show.
  const reactions =
    draft.stats?.reactions !== undefined ? playerLikeCount(player) : undefined;
  const stats = {
    ...(draft.stats ?? {}),
    ...(views !== undefined ? { views } : {}),
    ...(reactions !== undefined ? { reactions } : {}),
  };
  return {
    ...draft,
    author,
    postedAt,
    stats: Object.keys(stats).length > 0 ? stats : draft.stats,
  };
}
