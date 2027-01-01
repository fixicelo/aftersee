import type { PostDraft } from "../../../../types";
import { facebookCardDraft } from "./card";

/** facebook.saved — /saved/ result cards. */
export function fbSavedDraft(element: HTMLElement): PostDraft | null {
  return facebookCardDraft(element, { surface: "saved" });
}
