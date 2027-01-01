import type { PostDraft } from "../../../../types";
import { parsePermalink } from "../../../../canonical";
import { facebookCardDraft } from "./card";

/** facebook.photo-permalink — /photo/?fbid=… */
export function fbPhotoPermalinkDraft(element: HTMLElement): PostDraft | null {
  return facebookCardDraft(element, {
    surface: "post",
    selfPermalink: parsePermalink(location.href, "facebook"),
    photoStageFallback: true,
  });
}
