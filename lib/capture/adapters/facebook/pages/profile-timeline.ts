import type { PostDraft } from "../../../../types";
import { facebookCardDraft } from "./card";

/** facebook.profile-timeline — /<handle>/ and profile URL scripts. */
export function fbProfileTimelineDraft(element: HTMLElement): PostDraft | null {
  return facebookCardDraft(element, { surface: "profile" });
}
