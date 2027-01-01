import type { PostDraft } from "../../../../types";
import { extractWeiboCard } from "../card";

/**
 * Contract row `weibo.search` — Search results, https://s.weibo.com/weibo.
 */
export function extractSearchResult(element: HTMLElement): PostDraft | null {
  const draft = extractWeiboCard(element, "search");
  // s.weibo.com stamps its `refer_flag` tracking query on the timestamp link.
  // Search rows get the clean canonical URL while the pinned feed-card test
  // (observedUrl keeps refer_flag) stays unchanged.
  if (draft?.url && draft.shareUrl) draft.url = draft.shareUrl;
  return draft;
}
