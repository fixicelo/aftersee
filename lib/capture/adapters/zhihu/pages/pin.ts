import type { PostDraft } from "../../../../types";
import { parsePermalink } from "../../../../canonical";
import { answerIdOf, currentZhihuHref, extractDetail } from "../detail";

/**
 * Contract row `zhihu.pin` — a standalone /pin/<id> page.
 * A pin is a short post with a .RichText body, so the answer-detail reader
 * (title/body/media/stats) fits once the permalink is supplied.
 */
export function extractPin(element: HTMLElement): PostDraft | null {
  return extractDetail(element, answerIdOf(element) ?? "", parsePermalink(currentZhihuHref(element), "zhihu"));
}
