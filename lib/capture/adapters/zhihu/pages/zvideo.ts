import type { PostDraft } from "../../../../types";
import { extractZvideo } from "../surfaces";

/**
 * Contract row `zhihu.zvideo` — a standalone /zvideo/<id> page.
 */
export function extractZvideoPage(element: HTMLElement): PostDraft | null {
  return extractZvideo(element);
}
