import type { PostDraft, Surface } from "../../../../types";

/**
 * Xiaohongshu page types.
 */
export type XiaohongshuPageType =
  | "home"
  | "search"
  | "note"
  | "discovery-item"
  | "profile"
  | "red-video"
  | "red-video-note"
  | "live-list"
  | "livestream";

/** One contract page type: its URL test and its dedicated item extractor. */
export interface XiaohongshuPage {
  /** Contract row id: `xiaohongshu.<type>`. */
  readonly id: `xiaohongshu.${XiaohongshuPageType}`;
  readonly type: XiaohongshuPageType;
  /** What PostDraft.context.surface records for items captured on this page. */
  readonly surface: Surface;
  /** Structural page test (pathname only, no locale text). Matchers are disjoint. */
  matches(url: URL): boolean;
  /** Dedicated extractor for one item on this page. */
  extract(element: HTMLElement): PostDraft | null;
}
