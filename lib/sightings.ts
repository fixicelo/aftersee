/**
 * A sighting is an encounter episode, not a write.
 *
 * Seeing the same card again after scrolling away for a few seconds is still
 * the same encounter; so is leaving and reopening the feed within the same
 * half hour. Only after a post has been out of sight for at least this long
 * does the next dwell count as another encounter. That keeps the number
 * meaningful while virtualised feeds, autoplaying video, resizes and ordinary
 * scrolling cannot inflate it.
 */
export const ENCOUNTER_GAP_MS = 30 * 60_000;

/**
 * Whether an observation at `at` begins another encounter rather than
 * continuing the current one.
 *
 * `previousSeenAt` must be the latest moment the post qualified as seen (the
 * last dwell while it was on screen), not the first moment of the visit.
 * A missing timestamp is a record from before this was tracked: never invent
 * an extra encounter for it.
 */
export function startsAnotherEncounter(previousSeenAt: number | null | undefined, at: number): boolean {
  if (
    typeof previousSeenAt !== "number" ||
    !Number.isFinite(previousSeenAt) ||
    previousSeenAt <= 0 ||
    !Number.isFinite(at)
  ) {
    return false;
  }
  return at - previousSeenAt >= ENCOUNTER_GAP_MS;
}
