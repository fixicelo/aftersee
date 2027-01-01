import type { PostDraft } from "../../../../types";
import { facebookCardDraft } from "./card";

/** facebook.search — /search/… result cards. */
export function fbSearchDraft(element: HTMLElement): PostDraft | null {
  return facebookCardDraft(element, { surface: "search" });
}
