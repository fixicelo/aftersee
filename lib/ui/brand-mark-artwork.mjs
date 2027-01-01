/* One source of truth for the Aftersee brand mark.
   Both the generated extension icons (scripts/generate-icons.mjs) and the
   in-app <BrandMark /> SVG render these exact shapes. Keep the template
   output identical when editing: the PNG icons are derived from it. */
export const BRAND_MARK = {
  size: 512,
  tile: { rx: 112, fill: "#15150F" },
  bookmark: {
    path:
      "M150 118c0-13.3 10.7-24 24-24h164c13.3 0 24 10.7 24 24v286c0 9.4-10.6 15.1-19 10.6l-87-45.9-87 45.9c-8.4 4.5-19-1.2-19-10.6V118Z",
    fill: "#F7F3E8",
  },
  dot: { cx: 318, cy: 176, r: 34, fill: "#D98A3D" },
};

export const brandMarkSvg = (size = 512) => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${BRAND_MARK.size} ${BRAND_MARK.size}">
  <rect width="${BRAND_MARK.size}" height="${BRAND_MARK.size}" rx="${BRAND_MARK.tile.rx}" fill="${BRAND_MARK.tile.fill}"/>
  <path d="${BRAND_MARK.bookmark.path}" fill="${BRAND_MARK.bookmark.fill}"/>
  <circle cx="${BRAND_MARK.dot.cx}" cy="${BRAND_MARK.dot.cy}" r="${BRAND_MARK.dot.r}" fill="${BRAND_MARK.dot.fill}"/>
</svg>`;
