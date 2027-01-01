/**
 * Substack page types, classified from the URL path alone. Substack is a
 * multi-page-type platform: the reader home, publication posts, note
 * permalinks (both `/note/c-…` and `/@handle/note/…`), profile note
 * permalinks and the search page each get their own extractor.
 */
export type SubstackPageType = "home" | "post" | "note" | "profile-note" | "search";

export function substackPageType(href: string): SubstackPageType {
  let path = "/";
  try {
    path = new URL(href).pathname;
  } catch {
    path = "/";
  }
  // Profile notes canonicalise there: `/profile/<id-slug>/note/<note-id>`.
  if (/^\/profile\/[^/]+\/note\//.test(path)) return "profile-note";
  // `/note/c-…` is a community note permalink; `/@handle/note/…` is the same
  // note on its author's page.
  if (/^\/@[^/]+\/note\//.test(path) || /^\/note\/[^/]+/.test(path)) return "note";
  if (/^\/p\//.test(path)) return "post";
  if (path.startsWith("/search")) return "search";
  return "home";
}
