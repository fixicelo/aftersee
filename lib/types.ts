/**
 * The domain model for Aftersee.
 *
 * A `PostDraft` is what a content script can see on screen right now.
 * A `CapturedPost` is what the background worker has committed to IndexedDB.
 * Everything is plain JSON so exports stay readable and versionable.
 *
 * v2 added the retrieval axes people actually remember: platform, author,
 * whether there was media, whether it was a group/forum post, and whether it
 * was an ad. All booleans are derived at capture time so the library never has
 * to re-open the original page to answer "was it an ad?".
 */

export type Platform =
  | "facebook"
  | "instagram"
  | "threads"
  | "x"
  | "xiaohongshu"
  | "reddit"
  | "hackernews"
  | "substack"
  | "bluesky"
  | "youtube"
  | "weibo"
  | "zhihu"
  | "douyin"
  | "web";

export type PostKind =
  | "post"
  | "article"
  | "reel"
  | "video"
  | "photo"
  | "story"
  | "thread"
  | "note"
  | "unknown";

/** Where in the product the post was seen. */
export type Surface =
  | "home"
  | "profile"
  | "group"
  | "forum"
  | "explore"
  | "reels"
  | "search"
  | "saved"
  | "post"
  | "unknown";

export type IdQuality = "canonical" | "derived";

export interface Author {
  name: string;
  handle?: string;
  url?: string;
  avatar?: string;
  /**
   * Platform-native user id (X rest_id, Facebook profile id, 小紅書 user id…).
   * Names collide and handles get renamed; an id is the only stable identity.
   * Optional because most adapters still only see a name in the card DOM.
   */
  id?: string;
  /** Follower / subscriber count the page showed next to the author. */
  followers?: number;
  followersLabel?: string;
  /** The page showed a verified / official-account badge for this author. */
  verified?: boolean;
}

export interface MediaRef {
  /** Absolute URL of the image (or video poster) as seen at capture time. */
  url: string;
  kind: "image" | "video" | "poster";
  alt?: string;
  width?: number;
  height?: number;
  /**
   * Content-addressed key of a locally stored frame snapshot (v7 media
   * store). The snapshot is only a local fallback for posts whose remote
   * media URL stops resolving, or for video posts that never expose one.
   */
  snapshot?: string;
}

export interface PostContext {
  surface: Surface;
  /** Page, group, subreddit or profile name when the page exposes one. */
  sourceName?: string;
  sourceUrl?: string;
  /** Human-readable site for manual saves (e.g. "reddit.com"). */
  siteName?: string;
  /** True when the post carries a paid/sponsored label. */
  sponsored?: boolean;
}

/**
 * A quoted or reposted post, kept as a shallow snapshot.
 *
 * Depth is capped at two: "A quotes B quotes C" collapses C into B's text and
 * records `innerDepth: 2`. Unbounded nesting would let one capture balloon and
 * makes the drawer unreadable. Media stays URL-only, like everything else.
 */
export interface QuotedRef {
  platform: Platform;
  externalId?: string;
  url?: string | null;
  author: Author;
  text: string;
  media: MediaRef[];
  postedAt?: number | null;
  postedLabel?: string | null;
  /** Language declared on the quoted post's own text (BCP-47-ish). */
  lang?: string;
  /** "Translated from Chinese" — the quoted post was shown in translation. */
  translatedFrom?: string;
  /** The quoted post's hidden original text when it was shown in translation. */
  sourceText?: string;
  /** The quoted card's own counters (never merged into the outer post). */
  stats?: PostStats;
  /** Threads topic tags shown on the quoted post itself. */
  topics?: string[];
  /** 1 for a plain quote, 2 when the quoted post itself quoted something. */
  innerDepth?: number;
  /** The quoted post was already deleted, private or login-gated. */
  unavailable?: boolean;
}

/**
 * How much of a post we actually managed to read. Derived, never stored:
 * a sparse record (no permalink, no author, no text) should look sparse in the
 * library instead of pretending to be complete.
 */
export type CaptureQuality = "full" | "partial" | "sparse";

/**
 * One named reaction counter, in the platform's own words ("Like", "Haha",
 * 赞同, 喜欢). Platforms do not share a reaction vocabulary — and some show
 * several counters at once — so the breakdown is kept by label instead of
 * being flattened into `reactions`.
 */
export interface ReactionCount {
  /** The label the page showed next to this count. */
  label: string;
  count: number;
}

export interface PostStats {
  /**
   * The platform's headline positive-response total: Facebook's visible
   * "See who reacted" number, Zhihu's 赞同, X's likes. Not necessarily the sum
   * of `reactionTypes` — the page often omits types, and some platforms show
   * overlapping counters.
   */
  reactions?: number;
  comments?: number;
  shares?: number;
  /** Reposts/quotes, when the platform distinguishes them from shares. */
  reposts?: number;
  /** View/impression count as shown at capture time. */
  views?: number;
  /** Saves/collects/bookmarks, when the platform distinguishes them from reactions. */
  collects?: number;
  /** Quotes of a post, when the platform reports that counter separately. */
  quotes?: number;
  /**
   * Per-type reaction counters the card rendered, largest first. Absent when
   * the platform only shows one undifferentiated number.
   */
  reactionTypes?: ReactionCount[];
  /**
   * A platform's popularity label when the page shows heat instead of a
   * numeric counter (e.g. Zhihu's hot list "<count> 万热度"). Kept as the display
   * string because the unit is part of what the page actually said.
   */
  heat?: string;
}

/** Platform-specific post classification, e.g. Hacker News Ask/Show/Launch/Poll. */
export type PostSubtype = "ask" | "show" | "launch" | "poll" | "job" | "tell";

/** One choice of a poll, with the score the page showed when it was read. */
export interface PollOption {
  text: string;
  points?: number;
}

/** The link card a platform rendered for a post's outbound link. */
export interface LinkPreview {
  title?: string;
  description?: string;
  siteName?: string;
  /** Preview image URL; kept as a URL string only. */
  image?: string;
}

export interface PostDraft {
  platform: Platform;
  externalId: string;
  idQuality: IdQuality;
  kind: PostKind;
  /**
   * The URL exactly as the feed exposed it (signed params and all), so "open
   * original" reopens the same post. Null when the DOM never exposed one.
   */
  url: string | null;
  /** Clean, tracking-free link for sharing/copying. Null for derived ids. */
  shareUrl?: string | null;
  author: Author;
  text: string;
  media: MediaRef[];
  context: PostContext;
  stats?: PostStats;
  /**
   * For link posts and aggregators: where the post actually points. Hacker
   * News and Reddit otherwise only keep the discussion permalink.
   */
  outboundUrl?: string | null;
  /** BCP-47 language tag the text element or page declared, when present. */
  lang?: string;
  /** Longer description the card only teases (e.g. a YouTube description). */
  description?: string;
  /** Video / audio length in seconds, when the DOM exposes it. */
  durationSec?: number;
  /** True when the page labelled the post as edited. */
  edited?: boolean;
  /**
   * When the stored text is a translation, the label X showed for it
   * ("Translated from Chinese"). Absent when the text is the original.
   */
  translatedFrom?: string;
  /** The original-language text when `text` is a translation. */
  sourceText?: string;
  /** Topic labels the platform attaches (e.g. Threads topic tags) — not user tags. */
  topics?: string[];
  /** Posting client the page showed, e.g. "来自 iPhone客户端" (Weibo). */
  source?: string;
  /** Audio attribution shown on a reel, e.g. "handle • Original audio". */
  audio?: string;
  /** Co-author handles when the platform names collaborators (IG collab). */
  coauthors?: string[];
  /** Audience / privacy label the page showed, e.g. "Shared with Public". */
  audience?: string;
  /** Region / IP attribution the page showed, e.g. XHS "Region". */
  location?: string;
  /** Title / description / site name / image of a rendered link card. */
  linkPreview?: LinkPreview;
  /** Platform subtype, e.g. HN's "ask" / "show" / "launch" / "poll" / "job" / "tell". */
  subtype?: PostSubtype;
  /** Poll choices in the order the page showed them. */
  pollOptions?: PollOption[];
  /** Title of an X Article preview card; the Article body itself is not saved. */
  articleTitle?: string;
  /** Reddit post flair text as the card rendered it. */
  flair?: string;
  /** True when the platform flagged the post as mature (Reddit NSFW). */
  nsfw?: boolean;
  /** True when the platform flagged the post as a spoiler. */
  spoiler?: boolean;
  /** True when the page says the article is bound by a paywall (Substack). */
  paywalled?: boolean;
  /** Quote/repost snapshot, when the card embeds another post. */
  quoted?: QuotedRef | null;
  /**
   * X conversation replies: handle(s) of the post this reply answered. Only
   * set when the post was captured as a reply in an opened status view; feed
   * posts (including feed-form replies) and the focal post of a status page
   * stay protagonist records without these fields.
   */
  replyTo?: string[];
  /** Status id of the opened conversation post this reply belongs to. */
  replyToId?: string;
  /**
   * Snapshot of the immediate post this reply answered. Captured only in an
   * opened conversation when the platform's exact-ID payload included both
   * the reply link and the parent record.
   */
  replyToPost?: QuotedRef | null;
  postedAt?: number | null;
  postedLabel?: string | null;
  capturedAt: number;
  /**
   * Ephemeral navigation hint from the capture engine: the content-derived
   * record the reader clicked before this canonical capture. Normalized for
   * transport, consumed by the database, and stripped before storage.
   */
  openedFrom?: string;
  /** Flags are optional on drafts: old adapters and old exports may omit them. */
  isAd?: boolean;
  isForum?: boolean;
  hasMedia?: boolean;
  /** Human-readable labels that triggered the ad classification. */
  adSignals?: string[];
}

/** What a profile/author page looks like when the user opens it. */
export interface ProfileDraft {
  platform: Platform;
  /** Handle or URL-derived key, e.g. "example" / "profile.php?id=4". */
  handle: string;
  name: string;
  url: string;
  avatar?: string;
  bio?: string;
  /** Whatever the page showed, e.g. "154K followers" / "<count> Followers". */
  followersLabel?: string;
  followers?: number;
  context: PostContext;
  capturedAt: number;
}

export interface CapturedProfile extends ProfileDraft {
  /** `${platform}:${handle}` — one record per author. */
  id: string;
  /** Total foreground time spent on this profile, ms. */
  viewMs: number;
  /** Number of separate page loads/visits. */
  visits: number;
  firstSeenAt: number;
  lastSeenAt: number;
  lastViewMs: number;
  saved: boolean;
  tags: string[];
  version: 1;
}

export interface CapturedPost extends PostDraft {
  /** `${platform}:${externalId}` — stable across captures. */
  id: string;
  /** Clean link derived at capture time; safe to send to another person. */
  shareUrl: string | null;
  /** Last dwell-qualified observation, refreshed while the card stays on screen. */
  lastSeenAt: number;
  /**
   * Number of encounter episodes: the first sighting, then one more each time
   * the post is seen again after at least 30 minutes out of sight
   * (`ENCOUNTER_GAP_MS` in lib/sightings.ts). Re-seeing it within the gap
   * refreshes `lastSeenAt` but does not add a count.
   */
  sightings: number;
  saved: boolean;
  /** User-managed; capture never changes saved/tags. */
  tags: string[];
  /** Total measured foreground reading time on this post, ms. */
  viewMs: number;
  /** Times the post was opened/seen in a page session. */
  views: number;
  lastViewedAt: number;
  /** Normalised author key used by the People facet. */
  authorKey: string;
  isAd: boolean;
  isForum: boolean;
  hasMedia: boolean;
  adSignals: string[];
  /** Schema version for schema evolution. */
  version: 1;
}

/** A named, ordered set of posts. Many-to-many: a post can sit in many. */
export interface Collection {
  id: string;
  name: string;
  description?: string;
  postIds: string[];
  createdAt: number;
  updatedAt: number;
}

/** The library filter state, captured verbatim so a saved search reopens it. */
export interface SavedSearchFilters {
  platform: Platform[];
  author: string[];
  kind: PostKind | "all";
  media: "any" | "image" | "video" | "none";
  ad: "any" | "only" | "exclude";
  forum: "any" | "only" | "exclude";
  savedOnly: boolean;
  tag: string | null;
  since: number | null;
  sort: "recent" | "seen" | "oldest" | "author" | "relevance";
  /** Optional so saved searches written before these filters existed still load. */
  quotedOnly?: boolean;
  taggedOnly?: boolean;
  dateFrom?: string | null;
  dateTo?: string | null;
  /** Post ids for the "posts quoting this" narrowing, when one is active. */
  quoteFilterIds?: string[] | null;
}

export interface SavedSearch {
  id: string;
  name: string;
  text: string;
  filters: SavedSearchFilters;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertResult {
  created: number;
  updated: number;
  skipped: number;
}

export interface DayCount {
  /** Local date key, e.g. <YYYY-MM-DD> */
  day: string;
  count: number;
}
