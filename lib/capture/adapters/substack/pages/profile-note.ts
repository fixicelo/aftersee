import type { PostDraft } from "../../../../types";
import { extractSubstackCard } from "./card";

/**
 * Substack profile note — `/profile/<id-slug>/note/<id>`. This is the
 * canonical destination of the `/note/c-<id>` redirect: the same note card
 * rendered on the author's profile page.
 */
export function extractSubstackProfileNote(element: HTMLElement): PostDraft | null {
  return extractSubstackCard(element);
}
