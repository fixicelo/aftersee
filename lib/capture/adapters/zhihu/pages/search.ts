import type { PostDraft } from "../../../../types";
import { extractSearchCard } from "../surfaces";

/**
 * Contract row `zhihu.search` — one `.SearchResult-Card` on /search.
 */
export function extractSearchResult(element: HTMLElement): PostDraft | null {
  return extractSearchCard(element);
}
