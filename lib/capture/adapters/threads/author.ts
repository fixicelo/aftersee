import { parseCompactCount } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import type { Author, Surface } from "../../../types";
import { isHiddenCount, profileHandleOf } from "./shared";

const AUTHOR_ANCHORS = ['a[href^="/@"]', 'a[href*="/@"]'];

/**
 * Threads shows only the handle as the author name. Dotted handles such as
 * `example.creator` look like a hostname to the generic "is this a
 * real name?" filter, so Threads explicitly allows name === handle.
 */
const AUTHOR_OPTIONS = { allowHandleName: true };
/**
 * Threads renders the verified checkmark as a small `svg[role="img"]` next to
 * the author anchor in the header row. Its accessible name is localized, but
 * the shape is stable: an icon that is not inside a link/button (actions and
 * menus carry those), that shares a scope with the matching handle anchor
 * before the row's `<time>` is reached. Accept that structure regardless of
 * its title/aria-label; keep the English label lookup as a fallback.
 */
function authorVerified(element: HTMLElement, author: Author, quoteNode?: HTMLElement | null): boolean {
  const handle = (author.handle ?? "").replace(/^@/, "").toLowerCase();
  if (!handle) return false;
  for (const badge of Array.from(element.querySelectorAll<SVGElement>('svg[role="img"]'))) {
    if (quoteNode?.contains(badge)) continue;
    if (badge.closest('a, button, [role="button"], [role="link"], time')) continue;
    let scope: HTMLElement | null = badge.parentElement;
    for (let depth = 0; scope && depth < 5; depth += 1, scope = scope.parentElement) {
      if (scope === element) break;
      if (scope.querySelector("time")) break;
      const match = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/@"]')).some(
        (anchor) => profileHandleOf(anchor) === handle,
      );
      if (match) return true;
    }
  }
  const badges = Array.from(
    element.querySelectorAll<SVGElement>('svg[role="img"][title="Verified"], svg[role="img"][aria-label="Verified"]'),
  );
  for (const badge of badges) {
    if (quoteNode?.contains(badge)) continue;
    let scope: HTMLElement | null = badge.parentElement;
    for (let depth = 0; scope && depth < 5; depth += 1, scope = scope.parentElement) {
      if (scope === element) break;
      if (scope.querySelector("time")) break;
      const match = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/@"]')).some(
        (anchor) => profileHandleOf(anchor) === handle,
      );
      if (match) return true;
    }
  }
  return false;
}
/** `/@handle/post/<id>` → `handle`, decoded, without the leading @. */
function handleFromPermalink(canonicalUrl: string | undefined): string | undefined {
  if (!canonicalUrl) return undefined;
  try {
    const match = new URL(canonicalUrl).pathname.match(/^\/@([^/]+)\/post\//);
    return match ? decodeURIComponent(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

/** The header handle can leak into the body when the author block is not
 * recognised; drop the exact handle lines as a defensive second line. */
function identityLines(handle: string | undefined): string[] {
  const bare = (handle ?? "").replace(/^@/, "").trim();
  return bare ? [bare, `@${bare}`] : [];
}
/**
 * Author follower count from a followers link: the card's own link when it
 * exposes one, otherwise the profile header — and only when the page is this
 * author's profile. Feed cards, quoted posts and the "people to follow"
 * suggestions sidebar (which shows its own follower counts) are never used.
 * `/verified_followers` is a fallback when `/followers` is absent.
 */
function followersFrom(
  element: HTMLElement,
  handle: string | undefined,
  surface: Surface,
  quote?: HTMLElement | null,
): Pick<Author, "followers" | "followersLabel"> {
  const bare = (handle ?? "").replace(/^@/, "").trim().toLowerCase();
  if (!bare) return {};
  const plain = `/@${bare}/followers`;
  const verified = `/@${bare}/verified_followers`;
  const pathOf = (anchor: HTMLAnchorElement): string => {
    try {
      return decodeURIComponent(new URL(anchor.href, "https://www.threads.com").pathname)
        .replace(/\/+$/, "")
        .toLowerCase();
    } catch {
      return "";
    }
  };
  const pick = (
    anchors: HTMLAnchorElement[],
    cardOnly: boolean,
  ): HTMLAnchorElement | null => {
    let plainHit: HTMLAnchorElement | null = null;
    let verifiedHit: HTMLAnchorElement | null = null;
    for (const anchor of anchors) {
      const path = pathOf(anchor);
      if (path !== plain && path !== verified) continue;
      if (isHiddenCount(anchor, element)) continue;
      if (cardOnly) {
        if (quote?.contains(anchor)) continue;
      } else if (anchor.closest('article, [data-pressable-container="true"]')) {
        continue;
      }
      if (path === plain) plainHit ??= anchor;
      else verifiedHit ??= anchor;
    }
    return plainHit ?? verifiedHit;
  };
  let anchor = pick(
    Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="followers"]')),
    true,
  );
  if (!anchor && surface === "profile") {
    const pagePath = decodeURIComponent(new URL(location.href).pathname).replace(/\/+$/, "").toLowerCase();
    if (pagePath === `/@${bare}`) {
      anchor = pick(
        Array.from(element.ownerDocument.querySelectorAll<HTMLAnchorElement>('a[href*="followers"]')),
        false,
      );
    }
  }
  if (!anchor) return {};
  const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
  const aria = normalizeWhitespace(anchor.getAttribute("aria-label") ?? "");
  const label = /\d/.test(text) ? text : /\d/.test(aria) ? aria : "";
  if (!label) return {};
  const followers = parseCompactCount(label);
  if (followers === undefined) return {};
  return { followers, followersLabel: label.slice(0, 80) };
}

export { AUTHOR_ANCHORS, AUTHOR_OPTIONS, authorVerified, handleFromPermalink, identityLines, followersFrom };
