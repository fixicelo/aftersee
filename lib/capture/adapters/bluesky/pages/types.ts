import type { PostDraft, Surface } from "../../../../types";

/**
 * Bluesky page types.
 */
export type BlueskyPageType = "home" | "profile" | "post" | "search";

/** One contract page type: its URL test and its dedicated card extractor. */
export interface BlueskyPage {
  /** Contract row id: `bluesky.<type>`. */
  readonly id: `bluesky.${BlueskyPageType}`;
  readonly type: BlueskyPageType;
  /** What PostDraft.context.surface records for cards captured on this page. */
  readonly surface: Surface;
  /** Structural page test (pathname only, no locale text). Matchers are disjoint. */
  matches(url: URL): boolean;
  /** Dedicated extractor for one post card on this page. */
  extract(element: HTMLElement): PostDraft | null;
}
