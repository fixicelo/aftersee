/**
 * The three Hacker News page types claimed by the surface contract.
 * `surfaceOf` still answers the generic Surface vocabulary for the archive
 * (home / post / profile); this is the dispatcher key that picks the
 * page-specific extractor for each contract row.
 */
export type HackerNewsPageType = "home" | "item" | "user";

/** Map a Hacker News URL onto the contract page type (the adapter's dispatcher key). */
export function hackerNewsPageType(href: string): HackerNewsPageType {
  let pathname = "/";
  try {
    pathname = new URL(href).pathname;
  } catch {
    pathname = "/";
  }
  if (pathname === "/item") return "item";
  if (pathname === "/user") return "user";
  return "home";
}
