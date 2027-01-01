import type { PostDraft } from "../../../../types";
import { facebookCardDraft } from "./card";

/** facebook.home-feed — https://www.facebook.com/ (and /home.php). */
export function fbHomeFeedDraft(element: HTMLElement): PostDraft | null {
  return facebookCardDraft(element, { surface: "home" });
}
