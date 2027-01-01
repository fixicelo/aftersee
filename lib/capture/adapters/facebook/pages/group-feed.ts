import type { PostDraft } from "../../../../types";
import { fbOutsidePermalinkDialog } from "../profile";
import { facebookCardDraft } from "./card";

/** facebook.group-feed — /groups/<id>/ and its sub-tabs. */
export function fbGroupFeedDraft(element: HTMLElement): PostDraft | null {
  // A /groups/<id>/posts/<postId> URL can sit in a dialog while the feed
  // behind it is still mounted. Only the dialog's own cards belong to it.
  if (fbOutsidePermalinkDialog(element)) return null;
  return facebookCardDraft(element, { surface: "group" });
}
