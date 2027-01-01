import type { PostDraft } from "../../../../types";
import { extractArticle } from "../surfaces";

/**
 * Contract row `zhihu.article` — a Zhuanlan article at /p/<id>.
 */
export function extractArticlePage(element: HTMLElement): PostDraft | null {
  return extractArticle(element);
}
