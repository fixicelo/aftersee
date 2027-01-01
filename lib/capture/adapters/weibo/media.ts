import type { MediaRef } from "../../../types";

/**
 * Weibo hashes its class names (`_text_gy36w_2`), so match on the stable
 * suffix and keep only genuine post media: no avatars, no emoji, no badges.
 */
function mediaFilter(media: MediaRef[]): MediaRef[] {
  // Weibo images are kept as URLs only (the product never downloads them).
  // Their sinaimg CDN rejects extension-origin requests with
  // ERR_BLOCKED_BY_ORB because of the missing/referrer mismatch; that is a
  // network property of the CDN, not a reason to drop the URL or fetch bytes.
  return media
    .filter((item) => {
      if (/face\.t\.sinajs\.cn|h5\.sinaimg\.cn\/upload/i.test(item.url)) return false;
      // tvaN / tvaxN .sinaimg.cn/crop.* is an avatar (the card header's own
      // avatar and the small uploader avatar the video player repeats).
      // `tva.../large/` remains a valid video poster, so only the crop path
      // is evidence. The numeric form (tva2, tva3, …) is the same avatar CDN
      // as tvaxN.
      if (/\/\/tva(?:x\d*|\d+)\.sinaimg\.cn\/(?:[^?#]*\/)?crop\./i.test(item.url)) return false;
      if (item.alt && /^\[.+\]$/.test(item.alt)) return false; // emoji shortcodes
      if (item.kind === "image" && item.width !== undefined && item.width < 120) return false;
      return true;
    })
    .slice(0, 9);
}


export { mediaFilter };
