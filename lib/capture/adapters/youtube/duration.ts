import {
  authorIdFromHref,
  buildDraft,
  mediaFor,
  parseCompactCount,
  pickAuthor,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { isYoutubeLogoPlaceholder } from "../../../media";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import type { PlayerResponse } from "./player";

function positiveSeconds(raw: unknown): number | undefined {
  let value: number | undefined;
  if (typeof raw === "number") value = raw;
  else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) value = Number(raw.trim());
  if (value === undefined || !Number.isFinite(value)) return undefined;
  value = Math.trunc(value);
  return value > 0 && Number.isSafeInteger(value) ? value : undefined;
}

function isoDurationSeconds(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const match = raw.trim().match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (!match) return undefined;
  const total =
    Number(match[1] ?? 0) * 86_400 +
    Number(match[2] ?? 0) * 3_600 +
    Number(match[3] ?? 0) * 60 +
    Number(match[4] ?? 0);
  if (!Number.isFinite(total)) return undefined;
  const seconds = Math.round(total);
  return seconds > 0 ? seconds : undefined;
}

/** Clock badges: "3:34", "1:02:46"; compressed ("1h2m") forms are rejected. */
function clockDuration(raw: string | null | undefined): number | undefined {
  const text = normalizeWhitespace(raw ?? "");
  const match = text.match(/^(?:(\d{1,3}):)?(\d{1,3}):(\d{2})$/);
  if (!match) return undefined;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (seconds > 59) return undefined;
  if (match[1] && minutes > 59) return undefined;
  const total = hours * 3_600 + minutes * 60 + seconds;
  return total > 0 ? total : undefined;
}

function watchDuration(element: HTMLElement, player: PlayerResponse | null): number | undefined {
  const doc = element.ownerDocument;
  const fromPlayer =
    positiveSeconds(player?.videoDetails?.lengthSeconds) ??
    positiveSeconds(player?.microformat?.playerMicroformatRenderer?.lengthSeconds);
  if (fromPlayer !== undefined) return fromPlayer;
  const meta = doc.querySelector<HTMLMetaElement>('meta[itemprop="duration"]');
  const fromMeta = isoDurationSeconds(meta?.content);
  if (fromMeta !== undefined) return fromMeta;
  for (const selector of [".ytp-time-duration", "#movie_player .ytp-time-duration"]) {
    const node = doc.querySelector<HTMLElement>(selector);
    const seconds = clockDuration(node?.textContent ?? "");
    if (seconds !== undefined) return seconds;
  }
  return undefined;
}

function cardDuration(element: HTMLElement): number | undefined {
  // Read the visible text node inside each badge: the badge host's textContent
  // repeats the label ("1:02:471:02:47"), which never parses as a clock.
  const badges = Array.from(
    element.querySelectorAll<HTMLElement>(
      "ytd-thumbnail-overlay-time-status-renderer, yt-thumbnail-badge-view-model",
    ),
  );
  for (const badge of badges) {
    const leaf = badge.querySelector<HTMLElement>(".ytBadgeShapeText, #text") ?? badge;
    const seconds = clockDuration(leaf.textContent ?? "");
    if (seconds !== undefined) return seconds;
  }
  // Shorts have no duration badge; the inline player knows its own length.
  const video = element.querySelector<HTMLVideoElement>("video");
  const duration = video?.duration;
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) return Math.round(duration);
  return undefined;
}


export { positiveSeconds, isoDurationSeconds, clockDuration, watchDuration, cardDuration };
