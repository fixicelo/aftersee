import type { PostDraft } from "../../../../types";
import { parsePermalink } from "../../../../canonical";
import { isReelWatchPage, reelWatchSettled } from "../reels";
import { facebookCardDraft } from "./card";

/** facebook.reel-watch — /reel/<id>/ dedicated Reels viewer. */
export function fbReelWatchDraft(element: HTMLElement): PostDraft | null {
  if (!isReelWatchPage() || !reelWatchSettled()) return null;
  return facebookCardDraft(element, {
    surface: "reels",
    selfPermalink: parsePermalink(location.href, "facebook"),
    reelViewer: true,
  });
}
