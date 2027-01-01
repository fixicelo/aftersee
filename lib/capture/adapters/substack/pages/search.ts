import type { PostDraft } from "../../../../types";
import { extractSubstackCard } from "./card";

/**
 * Substack search results (`/search/<query>`) — post and note result cards.
 * The search page reuses the reader feed card markup.
 */
export function extractSubstackSearch(element: HTMLElement): PostDraft | null {
  return extractSubstackCard(element);
}
