import {
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMedia } from "../../../media";
import { removeSearchParams } from "../../../url";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { cardTitle, postText } from "./text";
import { ownPermalink } from "./links";
import { authorFor } from "./author";
import { createdDate } from "./time";
import { attr } from "./shared";

/** A crosspost nests the original card inside the new one. */
function crosspostNode(element: HTMLElement): HTMLElement | null {
  return (
    Array.from(element.querySelectorAll<HTMLElement>("shreddit-post")).find((node) => node !== element) ??
    Array.from(element.querySelectorAll<HTMLElement>("[data-testid='post-container']")).find((node) => node !== element) ??
    null
  );
}

interface RedditQuote {
  node: HTMLElement;
  ref: QuotedRef;
  media: MediaRef[];
}

function crosspostOf(element: HTMLElement): RedditQuote | null {
  const node = crosspostNode(element);
  if (!node) return null;
  const permalink = ownPermalink(node);
  const title = cardTitle(node);
  const media = extractMedia(node, 6);
  const created = createdDate(attr(node, "created-timestamp"));
  return {
    node,
    ref: makeQuoted({
      platform: "reddit",
      externalId: permalink?.externalId,
      url: permalink?.canonicalUrl,
      author: authorFor(node),
      text: postText(node, title),
      media,
      postedAt: created.postedAt,
      postedLabel: created.postedLabel,
    }),
    media,
  };
}

export { crosspostNode, crosspostOf };
export type { RedditQuote };
