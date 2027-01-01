import { buildDraft, sourceContext } from "../../../adapter";
import type { Permalink } from "../../../../canonical";
import { normalizeWhitespace } from "../../../../text";
import type { Author, PostDraft, PostStats, Surface } from "../../../../types";
import { authorOf, followersOf } from "../author";
import { durationOf } from "../duration";
import { idFromAttributes, permalinkOf } from "../links";
import { mediaOf } from "../media";
import {
  CARD_SELECTOR,
  DETAIL_SELECTOR,
  FEED_SELECTOR,
  LOGIN_TEXT,
  editedOf,
  langOf,
} from "../shared";
import { statsOf } from "../stats";
import { textOf } from "../text";
import { dateLabelOf, parseDouyinDate } from "../time";

/**
 * `other` is any Douyin route without a dedicated detail/profile/search
 * extractor (for example /jingxuan); it keeps using the feed extractor.
 */
type DouyinPageType = "home" | "video" | "note" | "user" | "search" | "other";

interface DouyinDetailRef {
  kind: "video" | "note";
  id: string;
}

interface DouyinPageContext {
  href: string;
  surface: Surface;
  page: DouyinPageType;
  /** Set only for a /video/<id> or /note/<id> URL with a numeric aweme id. */
  detail: DouyinDetailRef | null;
}

function pathOf(href: string): string {
  try {
    return new URL(href).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return "/";
  }
}

function surfaceOfPath(path: string): Surface {
  if (/^\/(?:video|note)\//.test(path)) return "post";
  if (/^\/user\//.test(path)) return "profile";
  if (/\/search/.test(path)) return "search";
  return "home";
}

/**
 * `?modal_id=<aweme id>` opens a post in a modal over whatever route is behind
 * it. Douyin redirects the /video/<id> contract URL to this form (for example
 * /jingxuan?modal_id=<id>), so the URL still names the post being viewed.
 */
function modalIdOf(href: string): string | null {
  try {
    const value = new URL(href).searchParams.get("modal_id")?.trim();
    return value && /^\d{5,}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Classify the page from its URL alone. The pathname is the structural signal
 * shared by every Douyin locale: /video/<id> and /note/<id> are separate
 * detail page types even though both map to the `post` contract surface.
 * A numeric `modal_id` identifies a post modal on any route (home, /jingxuan,
 * search, profile).
 */
function douyinPageOf(href: string): DouyinPageContext {
  const path = pathOf(href);
  const modalId = modalIdOf(href);
  if (modalId) {
    return {
      href,
      surface: "post",
      page: "video",
      detail: { kind: "video", id: modalId },
    };
  }
  const detailMatch = /^\/(video|note)\/(\d{5,})/.exec(path);
  const detailKind = /^\/(video|note)\//.exec(path)?.[1];
  const page: DouyinPageType = detailKind
    ? detailKind === "note"
      ? "note"
      : "video"
    : /^\/user\//.test(path)
      ? "user"
      : /\/search/.test(path)
        ? "search"
        : path === "/"
          ? "home"
          : "other";
  return {
    href,
    surface: surfaceOfPath(path),
    page,
    detail: detailMatch
      ? { kind: detailMatch[1] === "note" ? "note" : "video", id: detailMatch[2]! }
      : null,
  };
}

/**
 * Structural identity of Douyin's own login surfaces: `#login-panel-new`
 * inside `#douyin-login-new-id`, with every subcomponent a
 * `#douyin_login_comp_*` element (for example the default phone-code dialog).
 * That dialog has no password field until its "Use Password" tab is opened,
 * so a password input alone would miss it.
 */
const LOGIN_STRUCTURE_SELECTOR =
  'input[type="password"], #login-panel-new, #douyin-login-new-id, [id^="douyin_login_"]';

function hasLoginStructure(element: HTMLElement): boolean {
  return (
    element.matches(LOGIN_STRUCTURE_SELECTOR) ||
    Boolean(element.querySelector(LOGIN_STRUCTURE_SELECTOR))
  );
}

/** Login wall copy, empty login dialogs and app-promo boxes must never become posts. */
function isLoginOnly(element: HTMLElement): boolean {
  if (element.matches(`${FEED_SELECTOR}, ${DETAIL_SELECTOR}, ${CARD_SELECTOR}`)) return false;
  const hasPost = element.querySelector(
    'video, [data-e2e-vid], [data-aweme-id], [data-e2e="video-desc"], [data-e2e="video-title"], [data-e2e="feed-active-video"]',
  );
  if (hasPost) return false;
  // A login dialog is recognizable without its wording: its own panel ids (or
  // a password field) can never belong to a post, even when Douyin localizes
  // the login copy.
  if (hasLoginStructure(element)) return true;
  const text = normalizeWhitespace(element.innerText || element.textContent || "");
  return LOGIN_TEXT.test(text);
}

/**
 * On a dedicated detail page the URL names the post being viewed. When the
 * detail root has no id (or only the generic data-e2e-aweme-id attribute,
 * which cannot express video vs note), the route is the authoritative id and
 * kind. A detail root that carries a *different* own id is trusted instead
 * (for example a dialog opened over the page).
 */
function detailPermalinkOf(
  element: HTMLElement,
  page: DouyinPageContext,
): Permalink | null {
  const derived = permalinkOf(element);
  const detail = page.detail;
  if (!detail) return derived;
  const isDetailRoot =
    element.matches(DETAIL_SELECTOR) || Boolean(element.querySelector(DETAIL_SELECTOR));
  if (!isDetailRoot) return derived;
  const ownId = idFromAttributes(element);
  if (ownId && ownId !== detail.id) return derived;
  const canonicalUrl = `https://www.douyin.com/${detail.kind}/${detail.id}`;
  if (derived && derived.externalId === detail.id) {
    return {
      ...derived,
      canonicalUrl,
      // A data-aweme-id-only element cannot express "note"; replace the
      // inferred /video/ URL rather than keeping it as the observed link.
      observedUrl: derived.kind === detail.kind ? derived.observedUrl : canonicalUrl,
      kind: detail.kind,
    };
  }
  return {
    externalId: detail.id,
    canonicalUrl,
    observedUrl: canonicalUrl,
    kind: detail.kind,
  };
}

interface DouyinDraftInput {
  href: string;
  surface: Surface;
  /** undefined = derive the permalink from the element itself. */
  permalink?: Permalink | null;
  /** undefined = derive the author from the element itself. */
  author?: Author;
  /** undefined = read the counters from the element itself. */
  stats?: PostStats | undefined;
}

/**
 * The field extraction shared by every Douyin page type: text, media,
 * counters, time, language, duration and edited state are read the same way
 * once the page extractor has supplied its page-level permalink/author facts.
 */
function buildDouyinDraft(element: HTMLElement, input: DouyinDraftInput): PostDraft | null {
  if (isLoginOnly(element)) return null;
  const permalink = input.permalink === undefined ? permalinkOf(element) : input.permalink;
  const text = textOf(element);
  const media = mediaOf(element, { gallery: /^\/note\//.test(pathOf(input.href)) });
  if (!permalink && text.length < 8 && media.length === 0) return null;
  if (!permalink && !text && media.length === 0) return null;
  // Login-wall cards carry no shareable video at all; never let their promo
  // copy slip through as a post.
  const rawText = normalizeWhitespace(element.innerText || element.textContent || "");
  if (!permalink && text.length < 40 && LOGIN_TEXT.test(rawText)) return null;

  const label = dateLabelOf(element);
  const author: Author = { ...(input.author ?? authorOf(element)) };
  const followers = followersOf(element);
  if (followers) {
    author.followers = followers.count;
    author.followersLabel = followers.label;
  }
  return buildDraft({
    platform: "douyin",
    element,
    permalink,
    author,
    text,
    media,
    context: sourceContext(input.surface, "抖音", input.href),
    postedLabel: label,
    postedAt: parseDouyinDate(label),
    stats: input.stats ?? statsOf(element),
    lang: langOf(element),
    durationSec: durationOf(element),
    edited: editedOf(element) || undefined,
  });
}

export type { DouyinDetailRef, DouyinPageContext, DouyinPageType };
export {
  buildDouyinDraft,
  detailPermalinkOf,
  douyinPageOf,
  isLoginOnly,
  surfaceOfPath,
};
