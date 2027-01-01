import type { Author, MediaRef, PostDraft, PostStats } from "../../../../types";
import { buildDraft, parseCompactCount, sourceContext, safeHttpUrl } from "../../../adapter";
import { parsePermalink } from "../../../../canonical";
import { langOf } from "../detailmeta";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/** The intro row is "直播介绍 <description>"; drop the structural title span. */
function liveIntro(element: HTMLElement): string {
  const row = element.querySelector<HTMLElement>(".intro-row");
  if (!row) return "";
  const clone = row.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".intro-title").forEach((node) => node.remove());
  return (clone.textContent ?? "").trim();
}

function liveAuthor(element: HTMLElement): Author {
  const name =
    element.querySelector<HTMLElement>(".anchor-name")?.textContent?.trim() ||
    element.querySelector<HTMLElement>(".mixed-host-nickname")?.textContent?.trim() ||
    "Unknown";
  const raw =
    element.querySelector<HTMLImageElement>(".mixed-host-avatar")?.currentSrc ||
    element.querySelector<HTMLImageElement>(".mixed-host-avatar")?.src ||
    "";
  const avatar = safeHttpUrl(raw);
  return avatar ? { name, avatar } : { name };
}

/**
 * Contract row `xiaohongshu.livestream` — one live room,
 * https://www.xiaohongshu.com/livestream/<id>.
 *
 * The room has no note-detail overlay (and no #detail-title), so it needs its
 * own reader. It exposes the host, the intro, the online count and the like
 * count; the running video is a blob: URL that cannot be stored directly, so
 * the room permalink stands in as the media target until a snapshot exists.
 */
export function extractXiaohongshuLivestreamItem(element: HTMLElement): PostDraft | null {
  const permalink = parsePermalink(location.href, "xiaohongshu");
  if (!permalink) return null;

  const author = liveAuthor(element);
  const intro = liveIntro(element);
  const text = intro || document.title;
  const views = parseCompactCount(
    element.querySelector<HTMLElement>(".xhs-multi-tab-count-number")?.textContent ?? "",
  );
  const reactions = parseCompactCount(
    element.querySelector<HTMLElement>(".like-num")?.textContent ?? "",
  );
  const stats: PostStats = {};
  if (views !== undefined) stats.views = views;
  if (reactions !== undefined) stats.reactions = reactions;

  const media: MediaRef[] = element.querySelector("video")
    ? [{ url: permalink.observedUrl, kind: "video" }]
    : [];

  return buildDraft({
    platform: "xiaohongshu",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext("post", undefined, location.href),
    stats: Object.keys(stats).length > 0 ? stats : null,
    kind: "video",
    lang: langOf(element),
  });
}

export const xiaohongshuLivestreamPage: XiaohongshuPage = {
  id: "xiaohongshu.livestream",
  type: "livestream",
  surface: "post",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "livestream",
  extract: extractXiaohongshuLivestreamItem,
};
