import type { PostDraft, PostStats } from "../../../../types";
import { buildDraft, mediaFor, parseCompactCount, sourceContext } from "../../../adapter";
import { parsePermalink } from "../../../../canonical";
import { langOf } from "../detailmeta";
import { cardAuthor, cardText } from "../state";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.live-list` — the live-stream directory,
 * https://www.xiaohongshu.com/livelist?channel_id=&channel_type=featured_feed.
 *
 * A live-room card is not a note card: its only permalink is
 * /livestream/<id>, its cover is a plain poster image, and the counter next to
 * the fans icon is the room's current audience. The card is kept with the
 * shared video kind ("video") because the archive has no live-specific kind.
 */
export function extractXiaohongshuLiveListItem(element: HTMLElement): PostDraft | null {
  const anchor = element.querySelector<HTMLAnchorElement>('a[href*="/livestream/"]');
  const permalink = anchor ? parsePermalink(anchor.href, "xiaohongshu") : null;
  if (!permalink) return null;

  const author = cardAuthor(element);
  const text = cardText(element, author);
  const media = mediaFor(element);
  const views = parseCompactCount(
    element.querySelector<HTMLElement>(".fans-persona-wrapper")?.textContent ?? "",
  );
  const stats: PostStats | undefined = views === undefined ? undefined : { views };

  return buildDraft({
    platform: "xiaohongshu",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext("explore", undefined, location.href),
    stats: stats ?? null,
    kind: "video",
    lang: langOf(element),
  });
}

export const xiaohongshuLiveListPage: XiaohongshuPage = {
  id: "xiaohongshu.live-list",
  type: "live-list",
  surface: "explore",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "live-list",
  extract: extractXiaohongshuLiveListItem,
};
