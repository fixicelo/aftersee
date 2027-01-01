import type { PostDraft } from "../../../../types";
import { facebookCardDraft } from "./card";

/** facebook.explore — /explore/ and /hashtag/<tag> feeds. */
export function fbExploreDraft(element: HTMLElement): PostDraft | null {
  return facebookCardDraft(element, { surface: "explore" });
}
