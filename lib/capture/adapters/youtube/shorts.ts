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
import { EXPAND_HINT_RE } from "../../../ui-vocab";
import type { Author, MediaRef, PostDraft, PostStats, Surface } from "../../../types";
import { controlTexts, parseDisplayedCount } from "./counts";

/**
 * Shorts cards have no metadata row: their counts live in action aria labels
 * ("like this video along with 17 thousand other people", "View 125
 * comments"). The generic stats reader mistakes that "View 125 comments"
 * label for a view count, so reels read the two labels directly.
 *
 * The action bar and the (closed) comments panel are found structurally —
 * like-button-view-model / #contextual-info — so the counts do not depend on
 * the wording of the label; only the count numeral inside it is locale
 * formatted. The English label patterns stay as a fallback for the older
 * action markup.
 */
function shortsStats(element: HTMLElement): PostStats | undefined {
  let reactions: number | undefined;
  let comments: number | undefined;
  for (const control of Array.from(
    element.querySelectorAll<HTMLElement>("like-button-view-model button, like-button-view-model [role='button']"),
  )) {
    for (const text of controlTexts(control)) {
      const count = parseDisplayedCount(text);
      if (count !== undefined) {
        reactions = count;
        break;
      }
    }
    if (reactions !== undefined) break;
  }
  for (const info of Array.from(
    element.ownerDocument.querySelectorAll<HTMLElement>(
      "ytd-shorts ytd-engagement-panel-title-header-renderer #contextual-info, " +
        "ytd-reel-video-renderer-cow ytd-engagement-panel-title-header-renderer #contextual-info",
    ),
  )) {
    const count = parseDisplayedCount(normalizeWhitespace(info.textContent ?? ""));
    if (count !== undefined) {
      comments = count;
      break;
    }
  }
  for (const node of Array.from(element.querySelectorAll<HTMLElement>("[aria-label]"))) {
    const label = normalizeWhitespace(node.getAttribute("aria-label") ?? "");
    if (!label) continue;
    if (reactions === undefined) {
      const like = /like this video along with (.+?) other people/i.exec(label);
      if (like?.[1]) reactions = parseDisplayedCount(like[1]);
    }
    if (comments === undefined) {
      const view = /^view (.+?) comments?$/i.exec(label);
      if (view?.[1]) comments = parseDisplayedCount(view[1]);
    }
  }
  const stats: PostStats = {};
  if (reactions !== undefined) stats.reactions = reactions;
  if (comments !== undefined) stats.comments = comments;
  return Object.keys(stats).length > 0 ? stats : undefined;
}

const EXPAND_HINT = EXPAND_HINT_RE;

/** The comments header streams in after the player; poll it (bounded) so a
 *  watch row can carry the comment count instead of staying null. */
const WATCH_COMMENT_POLL_MS = 1_500;
const WATCH_COMMENT_POLL_ATTEMPTS = 10;


export { shortsStats, EXPAND_HINT, WATCH_COMMENT_POLL_MS, WATCH_COMMENT_POLL_ATTEMPTS };
