import { useLocale } from "@/lib/i18n";

/**
 * Shared "this remote image could not be loaded" mark.
 *
 * Aftersee stores media URLs, never the bytes, so a CDN can block or expire a
 * picture after it was captured. When that happens every surface needs to say
 * so rather than show an empty beige box, a broken-image glyph, or drop the
 * thumbnail entirely. The hatch pattern + crossed-out picture icon keeps the
 * placeholder visually distinct from real content.
 */
export function BrokenMediaIcon() {
  return (
    <svg
      className="media-unavailable-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M3 16.5l5-4.5 3.5 3 3-2.5 6.5 5.5" />
      <circle cx="8.5" cy="8.5" r="1.3" />
      <path d="M4 20L20 4" />
    </svg>
  );
}

export function MediaUnavailable({
  label,
  note,
  compact = false,
  className,
}: {
  /** Short visible label; defaults to "Couldn't load" in the active locale. */
  label?: string;
  /** Longer explanation; hidden in compact (thumbnail) mode where it would not fit. */
  note?: string;
  compact?: boolean;
  className?: string;
}) {
  const { t } = useLocale();
  const text = label ?? t("library.media.failed");
  const description = note ? `${text} — ${note}` : text;
  return (
    <span
      className={`media-unavailable${compact ? " is-compact" : ""}${className ? ` ${className}` : ""}`}
      role="img"
      aria-label={description}
      title={description}
    >
      <BrokenMediaIcon />
      <span className="media-unavailable-text">{text}</span>
      {note && !compact ? <span className="media-unavailable-note">{note}</span> : null}
    </span>
  );
}
