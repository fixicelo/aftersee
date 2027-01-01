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
import { ITEM_SELECTOR, MEDIA_HOSTS, attr } from "./shared";

// Reddit's bot/challenge redirect appends these to the page URL. They are
// one-time proof-of-work tokens, not part of the feed's identity, and storing
// them poisons context.sourceUrl. Drop just these keys; legitimate feed
// filters (e.g. ?sort=new) stay intact.
const REDDIT_CHALLENGE_PARAMS = /^(?:solution|js_challenge|jsc_.*)$/i;

function cleanSourceUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  removeSearchParams(url, (key) => REDDIT_CHALLENGE_PARAMS.test(key));
  return url.toString();
}

/**
 * Reddit also uses /user/<name>/comments/<id>/ permalinks, which the shared
 * canonical parser does not know. Ads commonly use exactly that shape.
 */
function userPostPermalink(raw: string): Permalink | null {
  let url: URL;
  try {
    url = new URL(raw, "https://www.reddit.com");
  } catch {
    return null;
  }
  const match = url.pathname.match(/^\/(?:user|u)\/([^/]+)\/comments\/([a-z0-9]+)/i);
  if (!match) return null;
  return {
    externalId: match[2]!,
    canonicalUrl: `https://www.reddit.com/user/${match[1]}/comments/${match[2]}/`,
    observedUrl: url.toString(),
    kind: "post",
  };
}

function subredditFromPath(pathname: string): string {
  const match = pathname.match(/^\/r\/([^/]+)/i);
  return match ? `r/${match[1]}` : "";
}

/** Reddit keeps the card permalink in an attribute, not only in an anchor. */
function ownPermalink(element: HTMLElement): Permalink | null {
  const raw = attr(element, "permalink");
  if (raw) {
    try {
      const resolved = new URL(raw, "https://www.reddit.com").href;
      const info = parsePermalink(resolved, "reddit") ?? userPostPermalink(resolved);
      if (info) return info;
    } catch {
      // Fall through to the anchors.
    }
  }
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/comments/"]'))) {
    const owner = anchor.closest(ITEM_SELECTOR);
    if (owner && owner !== element) continue;
    // Resolve the raw attribute against Reddit's origin rather than trusting
    // anchor.href: search results use root-relative links, and a page rendered
    // on another host (tests, mirrors) would otherwise lose the permalink.
    const href = anchor.getAttribute("href") || anchor.href;
    const info = parsePermalink(href, "reddit") ?? userPostPermalink(href);
    if (info) return info;
  }
  return pickPermalink(element, "reddit")?.info ?? null;
}

/** Link posts keep the outbound URL on `content-href`, not in the permalink. */
function outboundOf(element: HTMLElement): string | undefined {
  const postType = attr(element, "post-type");
  if (postType && postType !== "link") return undefined;
  const strongAnchor = element.querySelector<HTMLAnchorElement>('a[slot="full-post-link"], a[data-testid="outbound-link"]');
  const candidates = [
    strongAnchor?.href,
    attr(element, "content-href"),
    attr(element, "link-url"),
    attr(element, "url"),
  ].filter((value): value is string => Boolean(value));

  for (const raw of candidates) {
    const url = safeHttpUrl(raw);
    if (!url) continue;
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/^www\./, "");
      if (/(?:^|\.)reddit\.com$|(?:^|\.)redd\.it$/.test(host)) continue;
      if (MEDIA_HOSTS.test(host)) continue;
      if (/\.(?:jpe?g|png|gif|webp|mp4)$/i.test(parsed.pathname) && host !== "imgur.com") continue;
    } catch {
      continue;
    }
    return url;
  }
  return undefined;
}

export { REDDIT_CHALLENGE_PARAMS, cleanSourceUrl, userPostPermalink, subredditFromPath, ownPermalink, outboundOf };
