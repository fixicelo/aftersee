import type { PostDraft } from "../../../../types";
import { answerIdOf, extractDetail } from "../detail";

/**
 * Contract row `zhihu.question` — one answer card on /question/<qid>.
 */
export function extractQuestionAnswer(element: HTMLElement): PostDraft | null {
  const answerId = answerIdOf(element);
  return answerId ? extractDetail(element, answerId) : null;
}
