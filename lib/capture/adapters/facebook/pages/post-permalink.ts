import type { PostDraft } from "../../../../types";
import { fbOutsidePermalinkDialog } from "../profile";
import { facebookCardDraft } from "./card";

/** facebook.post-permalink — /<page>/posts/<id>, /permalink.php?story_fbid=… */
export function fbPostPermalinkDraft(element: HTMLElement): PostDraft | null {
  // On a post permalink URL the same card can be mounted in the overlay
  // dialog while the old feed stays behind it. The dialog's cards take the
  // address-bar permalink through facebookCardDraft's dialog default.
  if (fbOutsidePermalinkDialog(element)) return null;
  return facebookCardDraft(element, { surface: "post" });
}
