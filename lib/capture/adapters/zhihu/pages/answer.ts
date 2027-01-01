import type { PostDraft } from "../../../../types";
import { answerIdOf, extractDetail } from "../detail";

/**
 * Contract row `zhihu.answer` — /question/<qid>/answer/<aid> or /answer/<aid>.
 * Only the answer named by the URL is the post on this page.
 */
export function extractAnswerPermalink(element: HTMLElement, answerId: string): PostDraft | null {
  if (!element.matches(".AnswerItem") || answerIdOf(element) !== answerId) return null;
  return extractDetail(element, answerId);
}
