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
import type { PlayerCaptionTrack, PlayerResponse } from "./player";

const LANGUAGE_TAG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

function normalizeContentLanguage(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const tag = raw.trim().replace(/_/g, "-");
  return tag && tag.length <= 35 && LANGUAGE_TAG_RE.test(tag) ? tag : undefined;
}

/**
 * Content language, never the UI chrome's `<html lang>`: the player's
 * declared audio language, then the first caption track's language.
 */
function contentLanguage(player: PlayerResponse | null): string | undefined {
  const declared =
    normalizeContentLanguage(player?.videoDetails?.defaultAudioLanguage) ??
    normalizeContentLanguage(player?.microformat?.playerMicroformatRenderer?.defaultAudioLanguage);
  if (declared) return declared;
  const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!Array.isArray(tracks)) return undefined;
  for (const track of tracks) {
    if (!track || typeof track !== "object") continue;
    const tag = normalizeContentLanguage((track as PlayerCaptionTrack).languageCode);
    if (tag) return tag;
  }
  return undefined;
}


export { LANGUAGE_TAG_RE, normalizeContentLanguage, contentLanguage };
