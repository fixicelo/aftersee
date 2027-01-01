import type { PostDraft } from "../../../../types";
import { extractSubstackHome } from "./home";
import { extractSubstackNote } from "./note";
import { substackPageType, type SubstackPageType } from "./page-type";
import { extractSubstackPost } from "./post";
import { extractSubstackProfileNote } from "./profile-note";
import { extractSubstackSearch } from "./search";

export type { SubstackPageType } from "./page-type";
export { substackPageType } from "./page-type";

/** One dedicated extractor per Substack page type (classified by URL path). */
export const SUBSTACK_PAGE_EXTRACTORS: Record<SubstackPageType, (element: HTMLElement) => PostDraft | null> = {
  home: extractSubstackHome,
  post: extractSubstackPost,
  note: extractSubstackNote,
  "profile-note": extractSubstackProfileNote,
  search: extractSubstackSearch,
};
