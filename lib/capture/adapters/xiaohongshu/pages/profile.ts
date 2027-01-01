import type { PostDraft } from "../../../../types";
import { extractXiaohongshuItem } from "./card";
import { xiaohongshuPageTypeForUrl } from "./page-type";
import type { XiaohongshuPage } from "./types";

/**
 * Contract row `xiaohongshu.profile` — User profile, /user/profile/<user-id>.
 */
export function extractXiaohongshuProfileItem(element: HTMLElement): PostDraft | null {
  return extractXiaohongshuItem(element, "profile");
}

export const xiaohongshuProfilePage: XiaohongshuPage = {
  id: "xiaohongshu.profile",
  type: "profile",
  surface: "profile",
  matches: (url) => xiaohongshuPageTypeForUrl(url) === "profile",
  extract: extractXiaohongshuProfileItem,
};
