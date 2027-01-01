import type { PostDraft } from "../../../../types";
import { extractSubstackCard } from "./card";

/**
 * Substack note permalink — `/note/c-<id>` (community note) and
 * `/@handle/note/<id>` (note on the author's page). A note page is a single
 * note card; findItems has already picked the opened note over Recommended.
 */
export function extractSubstackNote(element: HTMLElement): PostDraft | null {
  return extractSubstackCard(element);
}
