import type { DayGroup, AdFilter, ForumFilter, MediaFilter, SortKey } from "@/lib/search";
import { activityBuckets, dayKey } from "@/lib/search";
import { resurfacedPosts } from "@/lib/resurface";
import type {
  CapturedPost,
  Collection,
  DayCount,
  MediaRef,
  Platform,
  PostKind,
  SavedSearch,
  SavedSearchFilters,
  Surface,
} from "@/lib/types";
import { t, type MessageKey } from "@/lib/i18n";
import { formatCount } from "@/lib/time";
import { PLATFORMS, platformLabel } from "@/lib/platforms";
import { isPlaceholderAuthorName } from "@/lib/validate";
import { isRelativeTimeText, parseRelativeTime } from "@/lib/text";

/* ------------------------------------------------------------------ */
/* Display labels (localized)                                          */
/* ------------------------------------------------------------------ */

const KIND_KEYS: Record<PostKind, MessageKey> = {
  post: "library.kind.post",
  article: "library.kind.article",
  reel: "library.kind.reel",
  video: "library.kind.video",
  photo: "library.kind.photo",
  story: "library.kind.story",
  thread: "library.kind.thread",
  note: "library.kind.note",
  unknown: "library.kind.unknown",
};

/** Localized label for a post kind; e.g. "Note" / "筆記" / "笔记". */
export function kindLabel(kind: PostKind): string {
  return t(KIND_KEYS[kind] ?? "library.kind.unknown");
}

const SURFACE_KEYS: Record<Surface, MessageKey> = {
  home: "library.surface.home",
  profile: "library.surface.profile",
  group: "library.surface.group",
  forum: "library.surface.forum",
  explore: "library.surface.explore",
  reels: "library.surface.reels",
  search: "library.surface.search",
  saved: "library.surface.saved",
  post: "library.surface.post",
  unknown: "library.surface.unknown",
};

/** Localized label for where a post was seen. */
export function surfaceLabel(surface: Surface): string {
  return t(SURFACE_KEYS[surface] ?? "library.surface.unknown");
}

/**
 * A breadcrumb for "where was this seen": platform › surface › source.
 * Some adapters set `sourceName` to the platform itself or to the author
 * (Instagram); those repeat what is already on the row, so drop them.
 * Compare against the platform's own metadata label too: the UI may be in
 * English ("Zhihu") while an adapter captured the site's own name ("知乎").
 */
export function locationTrail(post: CapturedPost): string[] {
  const platform = platformLabel(post.platform, post.context);
  const trail = [platform];
  const surface = post.context.surface;
  const surfaceName = surface === "unknown" ? "" : surfaceLabel(surface);
  if (surfaceName) trail.push(surfaceName);
  const source = post.context.sourceName?.trim();
  const names = new Set([
    platform,
    PLATFORMS[post.platform]?.label,
  ].filter((name): name is string => Boolean(name)));
  if (
    source &&
    !isPlaceholderAuthorName(source) &&
    !names.has(source) &&
    source !== surfaceName &&
    source !== post.author.name &&
    source !== post.author.handle
  ) {
    trail.push(source);
  }
  return trail;
}

const STAT_KEYS: Record<string, MessageKey> = {
  views: "library.stat.views",
  reactions: "library.stat.reactions",
  comments: "library.stat.comments",
  shares: "library.stat.shares",
  reposts: "library.stat.reposts",
  collects: "library.stat.collects",
};

/** Localized stat name for a stat entry key. */
export function statLabel(key: string): string {
  const messageKey = STAT_KEYS[key];
  return messageKey ? t(messageKey) : key;
}

/** "Today" and "Yesterday" come from non-localized date helpers; map them. */
export function dayLabelText(label: string): string {
  if (label === "Today") return t("library.day.today");
  if (label === "Yesterday") return t("library.day.yesterday");
  return label;
}

export function postCountLabel(count: number): string {
  return count === 1 ? t("library.postOne") : t("library.posts", { count: formatCount(count) });
}

export function personCountLabel(count: number): string {
  return count === 1 ? t("library.personOne") : t("library.people", { count: formatCount(count) });
}

export function matchCountLabel(count: number): string {
  return count === 1 ? t("library.matchOne") : t("library.matches", { count: formatCount(count) });
}

export function imageCountLabel(count: number): string {
  return count === 1 ? t("library.imageOne") : t("library.images", { count });
}

/** The media item a post's cover comes from: a real image first, then a video poster. */
export function coverMedia(media: MediaRef[]): MediaRef | undefined {
  return (
    media.find((item) => item.kind === "image") ??
    media.find((item) => item.kind === "poster") ??
    media.find((item) => item.kind === "video")
  );
}

/**
 * Honest media label for a list of remote references.
 *
 * Remote-only posts never claim a plain "N images": pictures are described as
 * remote images, while a video/reel whose only visual is a poster is described
 * as a remote cover. When the cover failed to load the label says so, so the
 * count can't read as if the picture were on screen.
 */
export function mediaCountLabel(media: MediaRef[], options: { failed?: boolean } = {}): string {
  const items = media;
  const count = items.length;
  const cover = coverMedia(items);
  const coverOnly = Boolean(cover && cover.kind !== "image");
  const base = coverOnly
    ? count === 1
      ? "library.media.coversOne"
      : "library.media.coversMany"
    : count === 1
      ? "library.media.imagesOne"
      : "library.media.imagesMany";
  if (!options.failed) return t(base, { count });
  const failed = coverOnly
    ? count === 1
      ? "library.media.coversFailedOne"
      : "library.media.coversFailedMany"
    : count === 1
      ? "library.media.imagesFailedOne"
      : "library.media.imagesFailedMany";
  return t(failed, { count });
}

const DAY_MS = 86_400_000;

const AGO_PREFIX_SRC =
  "hace|il y a|vor|há|fa|przed|před|πριν(?: από)?|לפני|قبل|منذ|for|för|cách đây";
const AGO_SUFFIX_SRC =
  "ago|前|전|назад|тому назад|тому|önce|temu|geleden|sedan|siden|sitten|trước|yang lalu|lalu|ที่แล้ว|fa|atrás|atras";
const LOCALISED_RELATIVE_RE = new RegExp(
  `(?:(?:${AGO_PREFIX_SRC})\\s+)?\\d+\\s*[\\p{L}\\p{M}.]+(?:\\s*(?:${AGO_SUFFIX_SRC}))?`,
  "giu",
);
const AGO_HINT_RE = new RegExp(
  `(?:^|\\s)(?:${AGO_PREFIX_SRC})(?=\\s|$)|(?:${AGO_SUFFIX_SRC})(?:\\.?\\s*)$`,
  "iu",
);
const JUST_NOW_RE =
  /(?:just now|刚刚|剛才|刚才|片刻前|たった今|방금|ahora mismo|hace un momento|hace instantes|à l'instant|maintenant|gerade eben|agora mesmo|agora|adesso|teraz|przed chwilą|только что|сейчас|щойно|зараз|الآن|الان|เมื่อสักครู่|לפני רגע|juuri nyt|netop|μόλις τώρα|éppen most|vừa xong|baru saja|şimdi|az önce)/iu;
const YESTERDAY_RE =
  /(?:yesterday|昨天|昨日|어제|ayer|hier|gestern|ontem|ieri|gisteren|wczoraj|вчера|вчора|dün|hôm qua|kemarin|أمس|بالأمس|เมื่อวาน|אתמול|eilen|igår|i går|včera|vakar|χθες|tegnap)/iu;
const DAY_BEFORE_RE =
  /(?:day before yesterday|前天|前天|그저께|anteayer|avant-hier|vorgestern|anteontem|altroieri|eergisteren|przedwczoraj|позавчера|позавчора|önceki gün|hôm kia|kemarin lusa|أول أمس|เมื่อวานซืน|一昨日|그제|προχθές|tegnapelőtt)/iu;
const TODAY_RE =
  /(?:today|今天|今日|오늘|hoy|aujourd'hui|heute|oggi|vandaag|dzisiaj|сегодня|сьогодні|bugün|hôm nay|hari ini|اليوم|วันนี้|今日|오늘|σήμερα|ma)/iu;

/**
 * Best-effort posted time derived from the human label a platform printed.
 *
 * Adapters normally set `postedAt`, but older records and labels that only
 * arrive as display text ("编辑于 昨天 <time> <region>", "<N> 小时前", "<M月D日> <time>")
 * still know when the post was published. The library uses this so the date
 * picker prefills the posted date rather than the capture time. Returns null
 * when the label carries no reliable date, so callers can fall back explicitly.
 */
export function derivePostedAt(label: string | null | undefined, now = Date.now()): number | null {
  if (!label) return null;
  const text = label.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const time = /(\d{1,2}):(\d{2})/.exec(text);
  const hour = time ? Number(time[1]) : 0;
  const minute = time ? Number(time[2]) : 0;
  const at = (year: number, month: number, day: number): number | null => {
    const date = new Date(year, month - 1, day, hour, minute, 0, 0);
    return Number.isFinite(date.getTime()) ? date.getTime() : null;
  };
  const base = new Date(now);
  if (JUST_NOW_RE.test(text)) return now;
  // The shared parser already knows the localised duration vocabulary
  // ("hace 3 horas", "vor 3 Stunden", "3時間前", "3 часа назад"). Only use
  // clauses that carry an explicit "ago" marker so calendar dates such as
  // "<M月D日>" are never mistaken for a duration.
  for (const clause of text.matchAll(LOCALISED_RELATIVE_RE)) {
    const phrase = clause[0].trim();
    if (!AGO_HINT_RE.test(phrase) || !isRelativeTimeText(phrase)) continue;
    const parsed = parseRelativeTime(phrase, new Date(now));
    if (parsed !== null) return parsed;
  }
  const full = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/.exec(text);
  if (full) {
    const year = Number(full[1]);
    const month = Number(full[2]);
    const day = Number(full[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return at(year, month, day);
  }
  const dayOffset = YESTERDAY_RE.test(text)
    ? 1
    : DAY_BEFORE_RE.test(text)
      ? 2
      : TODAY_RE.test(text)
        ? 0
        : null;
  if (dayOffset !== null) {
    const date = new Date(now);
    date.setDate(date.getDate() - dayOffset);
    return at(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }
  const monthDay = /(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/.exec(text);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      let value = at(base.getFullYear(), month, day);
      // A month-day label without a year means the most recent occurrence.
      if (value !== null && value > now + DAY_MS) value = at(base.getFullYear() - 1, month, day);
      return value;
    }
  }
  return null;
}

/**
 * The posted timestamp the UI should edit: real postedAt, derived label, else
 * capture time. Relative labels ("yesterday <time>", "3 hours ago") were written
 * by the platform when the page was captured, so they are anchored to
 * capturedAt — not to the moment the drawer happens to be opened later.
 */
export function effectivePostedAt(post: Pick<CapturedPost, "postedAt" | "postedLabel" | "capturedAt">): number {
  return post.postedAt ?? derivePostedAt(post.postedLabel, post.capturedAt) ?? post.capturedAt;
}

export function visitCountLabel(count: number): string {
  return count === 1 ? t("library.visitOne") : t("library.visits", { count });
}

/** Author-profile visits in the mixed timeline (distinct from post encounter count). */
export function visitPageCountLabel(count: number): string {
  return count === 1 ? t("library.timeline.visitOne") : t("library.timeline.visitMany", { count: formatCount(count) });
}

/** Accessible name for a row/card: "Author on platform[, toggle selection]". */
export function postRowAria(author: string, platform: string, selecting: boolean): string {
  return (
    t("library.a11y.postRow", { author, platform }) + (selecting ? t("library.a11y.toggleSelection") : "")
  );
}

/* ------------------------------------------------------------------ */
/* Saved-search state snapshots                                        */
/* ------------------------------------------------------------------ */

/** The subset of library state a saved search stores. */
export interface LibraryFilterState {
  platformFilter: Platform[];
  authorFilter: string[];
  kind: PostKind | "all";
  media: MediaFilter;
  ad: AdFilter;
  forum: ForumFilter;
  savedOnly: boolean;
  tag: string | null;
  since: number | null;
  sort: SortKey;
  quotedOnly: boolean;
  taggedOnly: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  quoteFilterIds: string[] | null;
}

export function filtersFromState(state: LibraryFilterState): SavedSearchFilters {
  return {
    platform: [...state.platformFilter],
    author: [...state.authorFilter],
    kind: state.kind,
    media: state.media,
    ad: state.ad,
    forum: state.forum,
    savedOnly: state.savedOnly,
    tag: state.tag,
    since: state.since,
    sort: state.sort,
    quotedOnly: state.quotedOnly,
    taggedOnly: state.taggedOnly,
    dateFrom: state.dateFrom,
    dateTo: state.dateTo,
    quoteFilterIds: state.quoteFilterIds ? [...state.quoteFilterIds] : null,
  };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function sameFilters(a: SavedSearchFilters, b: SavedSearchFilters): boolean {
  return (
    sameStringArray(a.platform, b.platform) &&
    sameStringArray(a.author, b.author) &&
    a.kind === b.kind &&
    a.media === b.media &&
    a.ad === b.ad &&
    a.forum === b.forum &&
    a.savedOnly === b.savedOnly &&
    a.tag === b.tag &&
    a.since === b.since &&
    a.sort === b.sort &&
    (a.quotedOnly ?? false) === (b.quotedOnly ?? false) &&
    (a.taggedOnly ?? false) === (b.taggedOnly ?? false) &&
    (a.dateFrom ?? null) === (b.dateFrom ?? null) &&
    (a.dateTo ?? null) === (b.dateTo ?? null) &&
    sameStringArray(a.quoteFilterIds ?? [], b.quoteFilterIds ?? [])
  );
}

/** True when the live query + filters still match the saved search exactly. */
export function savedSearchMatches(search: SavedSearch, query: string, state: LibraryFilterState): boolean {
  if (search.text.trim() !== query.trim()) return false;
  return sameFilters(search.filters, filtersFromState(state));
}

export function makeSavedSearchId(): string {
  return `search-${Math.random().toString(36).slice(2, 8)}`;
}

/** One-line human summary of a saved search, for rows and dialogs. */
export function describeSavedSearch(search: Pick<SavedSearch, "text" | "filters">): string {
  const parts: string[] = [];
  const text = search.text.trim();
  if (text) parts.push(`“${text}”`);
  const filters = search.filters;
  if (filters.platform.length > 0) parts.push(filters.platform.join(", "));
  if (filters.author.length > 0) {
    parts.push(
      filters.author.length === 1
        ? t("library.savedSearches.authorOne")
        : t("library.savedSearches.authorMany", { count: filters.author.length }),
    );
  }
  if (filters.kind !== "all") parts.push(kindLabel(filters.kind));
  if (filters.media !== "any") {
    parts.push(
      filters.media === "none"
        ? t("library.query.textOnly")
        : filters.media === "image"
          ? t("library.query.hasImage")
          : t("library.query.hasVideo"),
    );
  }
  if (filters.ad === "only") parts.push(t("library.query.adOnly"));
  if (filters.ad === "exclude") parts.push(t("library.query.noAds"));
  if (filters.forum === "only") parts.push(t("library.query.groupsForums"));
  if (filters.forum === "exclude") parts.push(t("library.query.mainFeeds"));
  if (filters.savedOnly) parts.push(t("library.nav.saved"));
  if (filters.tag) parts.push(`#${filters.tag}`);
  if (filters.since) parts.push(t("library.savedSearches.dateWindow"));
  if (filters.quotedOnly) parts.push(t("library.filter.quoted"));
  if (filters.taggedOnly) parts.push(t("library.filter.tagged"));
  if (filters.dateFrom || filters.dateTo) {
    parts.push(`${filters.dateFrom ?? "…"} – ${filters.dateTo ?? "…"}`);
  }
  if (filters.sort !== "recent") {
    parts.push(
      filters.sort === "oldest"
        ? t("library.sort.oldestFirst")
        : filters.sort === "seen"
          ? t("library.sort.recentlySeen")
          : filters.sort === "author"
            ? t("library.sort.author")
            : t("library.sort.bestMatch"),
    );
  }
  return parts.length > 0 ? parts.join(" · ") : t("library.savedSearches.everything");
}

/* ------------------------------------------------------------------ */
/* Rendered post order                                                 */
/* ------------------------------------------------------------------ */

/**
 * The grouped views slice day groups globally by `visibleCount`, so the DOM
 * order is the flattened group order, not the raw result order.
 */
export function flattenVisibleGroups(groups: DayGroup[], visibleCount: number): CapturedPost[] {
  const posts: CapturedPost[] = [];
  let remaining = visibleCount;
  for (const group of groups) {
    if (remaining <= 0) break;
    const shown = group.posts.slice(0, remaining);
    posts.push(...shown);
    remaining -= shown.length;
  }
  return posts;
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

export function collectionPostCounts(collections: Collection[], posts: CapturedPost[]): Map<string, number> {
  const counts = new Map<string, number>();
  if (collections.length === 0) return counts;
  const byId = new Map(posts.map((post) => [post.id, post] as const));
  for (const collection of collections) {
    let count = 0;
    for (const id of collection.postIds) if (byId.has(id)) count += 1;
    counts.set(collection.id, count);
  }
  return counts;
}

/** Move one id one slot up (-1) or down (1); returns the same array when out of bounds. */
export function reorderIds(ids: string[], movingId: string, direction: -1 | 1): string[] {
  const index = ids.indexOf(movingId);
  if (index < 0) return ids;
  const target = index + direction;
  if (target < 0 || target >= ids.length) return ids;
  const next = [...ids];
  const [item] = next.splice(index, 1);
  if (item === undefined) return ids;
  next.splice(target, 0, item);
  return next;
}

/* ------------------------------------------------------------------ */
/* Digest                                                              */
/* ------------------------------------------------------------------ */

export interface DigestAuthor {
  key: string;
  name: string;
  handle?: string;
  avatar?: string;
  count: number;
}

export interface DigestData {
  days: number;
  perDay: DayCount[];
  total: number;
  platforms: Array<{ platform: Platform; count: number }>;
  authors: DigestAuthor[];
  tags: Array<{ tag: string; count: number }>;
  /** Every distinct tag in the window — `tags` is only the top five. */
  tagTotal: number;
  busiest: { day: string; label: string; count: number } | null;
  resurfaced: CapturedPost[];
}

function localDayStart(day: string): number {
  const parts = day.split("-").map(Number);
  if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return Number.NaN;
  return new Date(parts[0]!, parts[1]! - 1, parts[2]!).getTime();
}

export function buildDigest(posts: CapturedPost[], days: number, now = Date.now()): DigestData {
  const perDay = activityBuckets(posts, days, now);
  const first = perDay[0];
  const start = first ? localDayStart(first.day) : now - (days - 1) * 86_400_000;
  const windowPosts = posts.filter((post) => post.capturedAt >= start);

  const platformCounts = new Map<Platform, number>();
  const authorCounts = new Map<string, DigestAuthor>();
  const tagCounts = new Map<string, number>();

  for (const post of windowPosts) {
    platformCounts.set(post.platform, (platformCounts.get(post.platform) ?? 0) + 1);
    const key = post.authorKey || post.author.name || "unknown";
    const existing = authorCounts.get(key);
    if (existing) existing.count += 1;
    else {
      authorCounts.set(key, {
        key,
        name: post.author.name || t("library.common.unknown"),
        handle: post.author.handle,
        avatar: post.author.avatar,
        count: 1,
      });
    }
    for (const tag of post.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }

  let busiest: DigestData["busiest"] = null;
  for (const bucket of perDay) {
    if (bucket.count > 0 && (busiest === null || bucket.count > busiest.count)) {
      busiest = { day: bucket.day, label: dayLabelFor(bucket.day, now), count: bucket.count };
    }
  }

  return {
    days,
    perDay,
    total: windowPosts.length,
    platforms: [...platformCounts.entries()]
      .map(([platform, count]) => ({ platform, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
    authors: [...authorCounts.values()].sort((a, b) => b.count - a.count).slice(0, 5),
    tags: [...tagCounts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
    tagTotal: tagCounts.size,
    busiest,
    resurfaced: resurfacedPosts(posts, now),
  };
}

function dayLabelFor(day: string, now: number): string {
  const timestamp = localDayStart(day);
  if (!Number.isFinite(timestamp)) return day;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - timestamp) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  const date = new Date(timestamp);
  return date.toLocaleDateString(undefined, { month: "long", day: "numeric" });
}

export { resurfacedPosts } from "@/lib/resurface";

/* ------------------------------------------------------------------ */
/* Date editing                                                        */
/* ------------------------------------------------------------------ */

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Format for an <input type="datetime-local">, in the viewer's local time. */
export function toDateTimeLocal(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

export function fromDateTimeLocal(value: string): number | null {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}
