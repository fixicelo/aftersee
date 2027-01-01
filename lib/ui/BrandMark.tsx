import { BRAND_MARK } from "./brand-mark-artwork.mjs";

/**
 * The in-app brand mark. Draws the same artwork as the generated extension
 * icons (scripts/icon-source.mjs shares the geometry) as SVG, so every
 * surface — sidebar, welcome, empty state, popup — shows the same logo.
 *
 * Size is controlled by the `size` prop (SVG attributes) or by CSS through
 * `className`, whichever the surrounding layout needs.
 */
export default function BrandMark({
  size = 25,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox={`0 0 ${BRAND_MARK.size} ${BRAND_MARK.size}`}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <rect
        width={BRAND_MARK.size}
        height={BRAND_MARK.size}
        rx={BRAND_MARK.tile.rx}
        fill={BRAND_MARK.tile.fill}
      />
      <path d={BRAND_MARK.bookmark.path} fill={BRAND_MARK.bookmark.fill} />
      <circle
        cx={BRAND_MARK.dot.cx}
        cy={BRAND_MARK.dot.cy}
        r={BRAND_MARK.dot.r}
        fill={BRAND_MARK.dot.fill}
      />
    </svg>
  );
}
