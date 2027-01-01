import { parseCompactCount } from "../../adapter";
import { normalizeWhitespace } from "../../../text";
import { innerTextLines } from "./shared";

function followerFromText(raw: string): { count: number; label: string } | null {
  const text = normalizeWhitespace(raw);
  if (!text || text.length > 40) return null;
  const forward =
    /^(?:粉丝|粉絲|关注者|關注者|追踪者|追蹤者)\s*[:：]?\s*([\d.,]+\s*(?:万|萬|亿|億|千|[wWkKmMbB])?\+?)$/.exec(
      text,
    );
  const reverse =
    /^([\d.,]+\s*(?:万|萬|亿|億|千|[wWkKmMbB])?\+?)\s*(?:粉丝|粉絲|关注者|關注者|追踪者|追蹤者)$/.exec(
      text,
    );
  const match = forward ?? reverse;
  if (!match) return null;
  const count = parseCompactCount(match[1]!);
  if (count === undefined) return null;
  return { count, label: text.slice(0, 80) };
}

/**
 * A dedicated data-e2e fans field can render only the number ("37.1K") with
 * the label in a sibling node. Inside such a structured field a bare compact
 * count is unambiguous, so no localized wording is needed.
 */
function bareFollowerFromField(raw: string): { count: number; label: string } | null {
  const text = normalizeWhitespace(raw);
  if (!text || text.length > 40) return null;
  if (!/^[\d.,]+\s*(?:万|萬|亿|億|千|[wWkKmMbB])?\+?$/.test(text)) return null;
  const count = parseCompactCount(text);
  return count === undefined ? null : { count, label: text.slice(0, 80) };
}

/**
 * The follower count is rendered by the author card ([data-e2e="user-info"] /
 * a dedicated data-e2e fans field), never by free caption text. A caption that
 * happens to mention "粉丝" must not become a follower count.
 */
function followersOf(element: HTMLElement): { count: number; label: string } | null {
  for (const node of Array.from(
    element.querySelectorAll<HTMLElement>(
      '[data-e2e*="fans"], [data-e2e*="Fans"], [data-e2e*="follower"], [data-e2e*="Follower"]',
    ),
  )) {
    if (node.matches('[data-e2e="user-info"]')) continue;
    const raw = node.textContent ?? "";
    const found = followerFromText(raw) ?? bareFollowerFromField(raw);
    if (found) return found;
  }
  const scope = element.matches('[data-e2e="user-info"]')
    ? element
    : element.querySelector<HTMLElement>('[data-e2e="user-info"]');
  if (!scope) return null;
  for (const node of Array.from(scope.querySelectorAll<HTMLElement>("span, div, p, a, em, strong"))) {
    if (node.children.length > 0) continue;
    const found = followerFromText(node.textContent ?? "");
    if (found) return found;
  }
  return null;
}
function authorOf(element: HTMLElement) {
  // The full video page has a profile card; stay inside it so recommendation
  // authors elsewhere on the page are not picked.
  const scope =
    element.matches('[data-e2e="user-info"]')
      ? element
      : element.querySelector<HTMLElement>('[data-e2e="user-info"]') ?? element;
  const links = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/user/"]')).filter(
    (anchor) => !/\/user\/self(?:[/?#]|$)/.test(anchor.getAttribute("href") ?? ""),
  );
  const linkText = (anchor: HTMLAnchorElement | null | undefined) =>
    normalizeWhitespace(anchor?.textContent ?? "").replace(/^@+/, "");

  const nickNode = element.querySelector<HTMLElement>(
    '[data-e2e="feed-video-nickname"], [data-feed-ad-click-refer="name"]',
  );
  let name = normalizeWhitespace(nickNode?.innerText || nickNode?.textContent || "").replace(/^@+/, "");
  if (!name) {
    const atLine = innerTextLines(scope).find((line) => /^@[^\s@].{0,40}$/.test(line));
    if (atLine) name = atLine.replace(/^@+/, "").trim();
  }
  const link =
    (name ? links.find((anchor) => linkText(anchor).includes(name)) : undefined) ??
    links.find((anchor) => linkText(anchor).length > 0) ??
    links[0];
  if (!name) name = linkText(link) || normalizeWhitespace(link?.getAttribute("aria-label") ?? "").replace(/^@+/, "");

  const href = link?.getAttribute("href") ?? "";
  const secUid = href.match(/\/user\/([^/?#]+)/)?.[1];
  let avatar: string | undefined;
  const avatarImg = Array.from(scope.querySelectorAll<HTMLImageElement>("img")).find((img) => {
    const hint = `${typeof img.className === "string" ? img.className : ""} ${
      img.getAttribute("src") ?? ""
    } ${img.getAttribute("alt") ?? ""}`;
    return /avatar|100x100|aweme-avatar/i.test(hint);
  });
  const avatarSrc = avatarImg?.currentSrc || avatarImg?.src;
  if (avatarSrc && !/^data:|^blob:/i.test(avatarSrc)) avatar = avatarSrc;

  return {
    name: name || "Unknown",
    handle: secUid,
    url: link?.href,
    avatar,
    id: secUid,
  };
}

export { followerFromText, bareFollowerFromField, followersOf, authorOf };
