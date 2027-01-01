import { normalizeWhitespace } from "../../../../text";
import type { Author, PostDraft } from "../../../../types";
import { authorOf, followersOf } from "../author";
import { CARD_SELECTOR, DETAIL_SELECTOR, FEED_SELECTOR } from "../shared";
import { buildDouyinDraft, type DouyinPageContext } from "./common";

const POST_CARD_SELECTOR = `${FEED_SELECTOR}, ${DETAIL_SELECTOR}, ${CARD_SELECTOR}`;

function profileHandleOf(href: string): string | undefined {
  try {
    return new URL(href).pathname.match(/^\/user\/([^/]+)/)?.[1];
  } catch {
    return undefined;
  }
}

/**
 * The profile's own header carries the author the post grid leaves out. The
 * scope is page-level and must stay outside every post card so a recommended
 * author cannot become the grid's owner.
 */
function profileOwnerOf(element: HTMLElement, href: string): Author | undefined {
  const handle = profileHandleOf(href);
  if (!handle) return undefined;
  const doc = element.ownerDocument;
  const outsideCards = (node: Element) => !node.closest(POST_CARD_SELECTOR);
  const withFollowers = (author: Author, scope: HTMLElement): Author => {
    const followers = followersOf(scope);
    return followers
      ? { ...author, followers: followers.count, followersLabel: followers.label }
      : author;
  };

  for (const info of Array.from(doc.querySelectorAll<HTMLElement>('[data-e2e="user-info"]')).filter(
    outsideCards,
  )) {
    const author = authorOf(info);
    if (author.name === "Unknown") continue;
    return withFollowers(
      {
        ...author,
        handle: author.handle ?? handle,
        id: author.id ?? handle,
        url: author.url ?? `https://www.douyin.com/user/${handle}`,
      },
      info,
    );
  }

  const ownLink = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href*="/user/"]')).find(
    (anchor) =>
      outsideCards(anchor) && (anchor.getAttribute("href") ?? "").includes(`/user/${handle}`),
  );
  if (ownLink) {
    const name = normalizeWhitespace(ownLink.textContent ?? "").replace(/^@+/, "");
    if (name) return { name, handle, url: ownLink.href, id: handle };
  }

  // The profile heading is a structural fallback (h1, not locale text).
  const heading = Array.from(doc.querySelectorAll<HTMLElement>("h1")).find(outsideCards);
  const name = normalizeWhitespace(heading?.innerText || heading?.textContent || "").replace(/^@+/, "");
  if (name) return { name, handle, url: `https://www.douyin.com/user/${handle}`, id: handle };
  return undefined;
}

/**
 * Contract row `douyin.user` — https://www.douyin.com/user/<secUid>.
 *
 * Grid cards show cover + caption + counts but often no author of their own.
 * Fall back to the page's profile header for name/handle/avatar/followers.
 */
export function extractProfilePost(element: HTMLElement, page: DouyinPageContext): PostDraft | null {
  let author: Author = authorOf(element);
  if (author.name === "Unknown") author = profileOwnerOf(element, page.href) ?? author;
  return buildDouyinDraft(element, { href: page.href, surface: page.surface, author });
}
