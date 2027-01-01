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
import { ITEM_SELECTOR, attr } from "./shared";

function authorFor(element: HTMLElement): Author {
  const name = attr(element, "author");
  const fullname = attr(element, "author-id") || attr(element, "author-fullname");
  const id = /^t2_[A-Za-z0-9]+$/.test(fullname) ? fullname : undefined;
  const avatarNode = Array.from(
    element.querySelectorAll<HTMLImageElement>('img[slot="author-avatar"], [slot="author-avatar"] img, a[href*="/user/"] img'),
  ).find((node) => {
    const owner = node.closest(ITEM_SELECTOR);
    return !owner || owner === element;
  });
  const avatar = safeHttpUrl(avatarNode?.currentSrc || avatarNode?.src) ?? undefined;
  return {
    name: name || "Unknown",
    handle: name || undefined,
    url: name ? `https://www.reddit.com/user/${name}/` : undefined,
    avatar,
    id,
  };
}

/** Ads have no `author` attribute; the advertiser is shown as "u/<name>". */
function adAuthor(element: HTMLElement): Author {
  const base = authorFor(element);
  if (base.name !== "Unknown") return base;
  let name = "";
  const anchor = Array.from(
    element.querySelectorAll<HTMLAnchorElement>('a[href*="/user/"], a[href*="/u/"]'),
  ).find((node) => {
    const owner = node.closest(ITEM_SELECTOR);
    return !owner || owner === element;
  });
  if (anchor) {
    try {
      const match = new URL(anchor.href).pathname.match(/^\/(?:user|u)\/([^/]+)/i);
      if (match) name = decodeURIComponent(match[1]!);
    } catch {
      // Fall back to the visible text below.
    }
  }
  if (!name) {
    const match = (element.innerText || element.textContent || "").match(/\bu\/([A-Za-z0-9_-]{2,})\b/);
    if (match) name = match[1]!;
  }
  if (!name || name.toLowerCase() === "me") return base;
  return {
    ...base,
    name,
    handle: name,
    url: `https://www.reddit.com/user/${name}/`,
  };
}

export { authorFor, adAuthor };
