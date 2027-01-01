/**
 * The six YouTube page types the surface contract claims to read.
 * `surfaceOf` only knows the generic Surface vocabulary (home/post/search/
 * reels/profile); Subscriptions shares `home` with the algorithmic home feed
 * but is a distinct route with its own feed composition, so it gets its own
 * page type and extractor file like every other row in the contract.
 */
export type YoutubePageType = "home" | "subscriptions" | "watch" | "shorts" | "search" | "channel";

/** Map a YouTube URL onto the contract page type (the adapter's dispatcher key). */
export function youtubePageType(href: string): YoutubePageType {
  let pathname = "/";
  try {
    pathname = new URL(href).pathname;
  } catch {
    pathname = "/";
  }
  if (pathname === "/watch") return "watch";
  if (pathname === "/feed/subscriptions" || pathname.startsWith("/feed/subscriptions/")) {
    return "subscriptions";
  }
  if (pathname.startsWith("/shorts")) return "shorts";
  if (pathname.startsWith("/results")) return "search";
  if (/^\/(?:@|channel\/|c\/|user\/)/.test(pathname)) return "channel";
  return "home";
}
