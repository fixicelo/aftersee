import type { PostDraft } from "../../../../types";
import { extractSubstackCard } from "./card";

/**
 * Substack home — the reader home feed (`/`), publication archives and the
 * reader inbox. Every entry is the same list card shape.
 */
export function extractSubstackHome(element: HTMLElement): PostDraft | null {
  return extractSubstackCard(element);
}
