import { PLATFORMS, platformLabel, platformShort, readableInk } from "../platforms";
import type { Platform, PostContext } from "../types";

export function PlatformChip({
  platform,
  context,
  withLabel = true,
  compact = false,
}: {
  platform: Platform;
  context?: PostContext;
  withLabel?: boolean;
  compact?: boolean;
}) {
  const meta = PLATFORMS[platform];
  const label = platformLabel(platform, context);
  return (
    <span
      className={`platform-chip platform-chip--${platform}${compact ? " is-compact" : ""}`}
      title={label}
      style={{ ["--platform-tint" as string]: meta.tint, ["--platform-ink" as string]: readableInk(meta.tint) }}
    >
      <span className="platform-badge" aria-hidden="true">
        {platformShort(platform, context)}
      </span>
      {withLabel ? (
        <span className="platform-name">{label}</span>
      ) : (
        <span className="sr-only">{label}</span>
      )}
    </span>
  );
}
