import type { PostDraft, Surface } from "../../../../types";

/**
 * X page types.
 *
 * Bookmarks and likes both record the shared "saved" surface, so a page's
 * identity is its contract type (URL shape), not its Surface value.
 */
export type XPageType =
  | "home-feed"
  | "profile"
  | "post"
  | "explore"
  | "search"
  | "bookmarks"
  | "likes";

/** One contract page type: its URL test and its dedicated card extractor. */
export interface XPage {
  /** Contract row id: `x.<type>`. */
  readonly id: `x.${XPageType}`;
  readonly type: XPageType;
  /** What PostContext.surface records for posts captured on this page. */
  readonly surface: Surface;
  /**
   * Structural page test. Matchers are disjoint for the same root; trailing
   * slashes normalised. `root` is the document whose selection state the test
   * may read (the History hub's selected tab); it defaults to the live document.
   */
  matches(url: URL, root?: ParentNode | null): boolean;
  /** Dedicated extractor for one post card on this page. */
  extract(element: HTMLElement): PostDraft | null;
}
