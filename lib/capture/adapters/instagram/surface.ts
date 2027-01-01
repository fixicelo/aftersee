import type { Surface } from "../../../types";

/**
 * What PostContext.surface records for an Instagram URL. This is the adapter's
 * historical surface classification (the surface contract pins the nine
 * contract URLs to these values); page-type routing lives in `./pages`.
 */
export function igSurface(pathname: string): Surface {
  if (pathname.startsWith("/reels") || pathname.startsWith("/reel/")) return "reels";
  if (pathname.startsWith("/explore")) return "explore";
  if (pathname.startsWith("/saved")) return "saved";
  if (pathname.startsWith("/stories")) return "post";
  if (/^\/p\//.test(pathname) || /^\/reel\//.test(pathname) || /^\/tv\//.test(pathname)) {
    return "post";
  }
  if (pathname === "/") return "home";
  if (/^\/[^/]+\/?$/.test(pathname)) return "profile";
  return "unknown";
}
