import type { PostDraft, Surface } from "../../../../types";
import type { ItemDiscoveryOptions, ItemDiscoveryResult } from "../../../adapter";

/**
 * Instagram page types.
 */
export type IgPageType =
  | "home-feed"
  | "explore"
  | "reels"
  | "saved"
  | "profile"
  | "post"
  | "reel-permalink"
  | "tv"
  | "story";

/** One contract page type: its route test, item discovery and extractor. */
export interface IgPage {
  /** Contract row id: `instagram.<type>`. */
  readonly id: `instagram.${IgPageType}`;
  readonly type: IgPageType;
  /** The surface the contract records for this page's URL. */
  readonly surface: Surface;
  /** Structural page test: URL shape only, no visible text. */
  matches(pathname: string): boolean;
  /** The posts this page shows (article cards, tile anchors or the watch card). */
  findItems(root: ParentNode): HTMLElement[];
  /** Diagnostic view of `findItems`: primary vs fallback discovery. */
  discoverItems?(root: ParentNode, options?: ItemDiscoveryOptions): ItemDiscoveryResult;
  /** Whether an element is one of this page's items. */
  isItem(element: Element): boolean;
  /** Dedicated extractor for one item on this page. */
  extract(element: HTMLElement): PostDraft | null;
  /** Optional late fill from the post's public embed page. */
  enrich?(draft: PostDraft, element: HTMLElement): Promise<PostDraft | null>;
  /** Optional same-page media snapshot (story video slides). */
  snapshot?(element: HTMLElement, draft: PostDraft): Promise<PostDraft | null>;
}
