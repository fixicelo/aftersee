import { hashString } from "./hash";
import { platformLabel } from "./platforms";
import type {
  Author,
  CapturedPost,
  CapturedProfile,
  Collection,
  PostStats,
  QuotedRef,
  SavedSearch,
} from "./types";
import { MAX_IMPORT_POSTS, normalizeMetaEntries, type MetaEntry } from "./validate";
import { buildZip, type ZipPart } from "./zip";

export const ARCHIVE_FORMAT = "aftersee-archive";
/** Current archive envelope version. */
export const ARCHIVE_VERSION = 2;

export interface ArchiveCounts {
  posts: number;
  profiles: number;
  collections: number;
  savedSearches: number;
  /** Rows from the IndexedDB `meta` store (visit timestamps, maintenance). */
  meta: number;
}

/** Optional sidecars that turn a posts backup into a full library archive. */
export interface ArchiveExtras {
  profiles?: CapturedProfile[];
  collections?: Collection[];
  savedSearches?: SavedSearch[];
  /** Local state from the `meta` store. */
  meta?: MetaEntry[];
}

export interface ArchiveFile {
  format: typeof ARCHIVE_FORMAT;
  version: typeof ARCHIVE_VERSION;
  exportedAt: string;
  /** Number of posts; mirrors `counts.posts`. */
  count: number;
  counts: ArchiveCounts;
  posts: CapturedPost[];
  profiles: CapturedProfile[];
  collections: Collection[];
  savedSearches: SavedSearch[];
  meta: MetaEntry[];
}

/** Build the versioned JSON envelope shared by the backup and interop paths. */
export function buildArchive(posts: CapturedPost[], extras: ArchiveExtras = {}): ArchiveFile {
  const profiles = extras.profiles ?? [];
  const collections = extras.collections ?? [];
  const savedSearches = extras.savedSearches ?? [];
  const meta = extras.meta ?? [];
  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    exportedAt: new Date().toISOString(),
    count: posts.length,
    counts: {
      posts: posts.length,
      profiles: profiles.length,
      collections: collections.length,
      savedSearches: savedSearches.length,
      meta: meta.length,
    },
    posts,
    profiles,
    collections,
    savedSearches,
    meta,
  };
}

/**
 * One JSON array rendered item by item.
 *
 * The archive can hold 100k posts, so `JSON.stringify` never sees the whole
 * collection at once: each record is serialised alone and the caller joins the
 * small pieces. That keeps peak memory to roughly the output size instead of
 * multiple transient copies of the full object graph.
 */
function jsonArray(key: string, items: unknown[]): string {
  if (items.length === 0) return `  "${key}": []`;
  const rows = items.map((item) => `    ${JSON.stringify(item)}`);
  return `  "${key}": [\n${rows.join(",\n")}\n  ]`;
}

function archiveJsonPieces(posts: CapturedPost[], extras: ArchiveExtras = {}): string[] {
  const archive = buildArchive(posts, extras);
  return [
    "{\n",
    `  "format": ${JSON.stringify(archive.format)},\n`,
    `  "version": ${archive.version},\n`,
    `  "exportedAt": ${JSON.stringify(archive.exportedAt)},\n`,
    `  "count": ${archive.count},\n`,
    `  "counts": ${JSON.stringify(archive.counts)},\n`,
    `${jsonArray("posts", archive.posts)},\n`,
    `${jsonArray("profiles", archive.profiles)},\n`,
    `${jsonArray("collections", archive.collections)},\n`,
    `${jsonArray("savedSearches", archive.savedSearches)},\n`,
    `${jsonArray("meta", archive.meta)}\n`,
    "}\n",
  ];
}

/** Serialise posts (plus optional profiles/collections/searches) as JSON. */
export function archiveToJson(posts: CapturedPost[], extras: ArchiveExtras = {}): string {
  return archiveJsonPieces(posts, extras).join("");
}

/** The same JSON as a Blob, ready to become a ZIP entry or a download. */
export function archiveJsonBlob(posts: CapturedPost[], extras: ArchiveExtras = {}): Blob {
  return new Blob(archiveJsonPieces(posts, extras), { type: "application/json;charset=utf-8" });
}

/* ------------------------------------------------------------------ */
/* Markdown / YAML                                                     */
/* ------------------------------------------------------------------ */

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+\-.!|>])/g, "\\$1");
}

const YAML_PLAIN = /^[A-Za-z0-9_][A-Za-z0-9 _./+()-]*$/;

/**
 * Quote a scalar for hand-written YAML frontmatter.
 *
 * Plain values stay plain so the export is easy to read. Anything that could be
 * parsed as structure (URL after a colon, a `#` comment, leading indicator
 * characters such as `@`, booleans, numbers, multiline text) falls back to a
 * JSON string — JSON's double-quoted syntax is a subset of YAML's, so quotes,
 * newlines and arbitrary long text stay safe without hand-rolling escapes.
 */
function yamlScalar(value: string | null | undefined): string {
  const text = value ?? "";
  if (text === "") return '""';
  if (/^(?:~|null|true|false|yes|no|on|off)$/i.test(text)) return JSON.stringify(text);
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return JSON.stringify(text);
  // Leading/trailing whitespace is insignificant to a YAML plain scalar, so it
  // would silently disappear; quote those instead of losing data.
  if (text !== text.trim()) return JSON.stringify(text);
  if (YAML_PLAIN.test(text) && !text.includes("#") && !/:\s|:$/.test(text)) return text;
  return JSON.stringify(text);
}

function isoDate(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function safeDate(value: number | null | undefined, fallback: Date): Date {
  const date = value == null ? new Date(Number.NaN) : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function yamlAuthorLines(indent: string, author: Author | undefined): string[] {
  const source = author ?? { name: "Unknown" };
  const lines = [
    `${indent}name: ${yamlScalar(source.name || "Unknown")}`,
    `${indent}handle: ${yamlScalar(source.handle ?? "")}`,
    `${indent}url: ${yamlScalar(source.url ?? "")}`,
    `${indent}avatar: ${yamlScalar(source.avatar ?? "")}`,
    `${indent}id: ${yamlScalar(source.id ?? "")}`,
  ];
  if (source.followersLabel) lines.push(`${indent}followersLabel: ${yamlScalar(source.followersLabel)}`);
  if (source.followers != null) lines.push(`${indent}followers: ${Math.trunc(source.followers)}`);
  if (source.verified) lines.push(`${indent}verified: true`);
  return lines;
}

function yamlStats(stats: PostStats | undefined): string {
  if (!stats) return "{}";
  const parts: string[] = [];
  const keys: Array<keyof PostStats> = ["reactions", "comments", "shares", "reposts", "collects", "quotes", "views"];
  for (const key of keys) {
    const value = stats[key];
    if (typeof value === "number" && Number.isFinite(value)) parts.push(`${key}: ${Math.trunc(value)}`);
  }
  if (stats.heat) parts.push(`heat: ${yamlScalar(stats.heat)}`);
  const types = stats.reactionTypes ?? [];
  if (types.length > 0) {
    const rows = types.map((entry) => `{label: ${yamlScalar(entry.label)}, count: ${Math.trunc(entry.count)}}`);
    parts.push(`reactionTypes: [${rows.join(", ")}]`);
  }
  return parts.length > 0 ? `{${parts.join(", ")}}` : "{}";
}

function quotedFrontmatterLines(quoted: QuotedRef, field = "quoted"): string[] {
  const lines = [
    `${field}:`,
    `  platform: ${quoted.platform}`,
    "  author:",
    ...yamlAuthorLines("    ", quoted.author),
    `  url: ${yamlScalar(quoted.url ?? "")}`,
  ];
  if (quoted.externalId) lines.push(`  externalId: ${yamlScalar(quoted.externalId)}`);
  lines.push(`  text: ${yamlScalar(quoted.text ?? "")}`);
  if (quoted.postedAt != null) lines.push(`  postedAt: ${yamlScalar(isoDate(quoted.postedAt))}`);
  if (quoted.postedLabel) lines.push(`  postedLabel: ${yamlScalar(quoted.postedLabel)}`);
  if (quoted.lang) lines.push(`  lang: ${yamlScalar(quoted.lang)}`);
  if (quoted.translatedFrom) lines.push(`  translatedFrom: ${yamlScalar(quoted.translatedFrom)}`);
  if (quoted.sourceText) lines.push(`  sourceText: ${yamlScalar(quoted.sourceText)}`);
  if (quoted.stats) lines.push(`  stats: ${yamlStats(quoted.stats)}`);
  if (quoted.topics?.length) {
    lines.push(`  topics: [${quoted.topics.map((topic) => yamlScalar(topic)).join(", ")}]`);
  }
  if (quoted.innerDepth != null) lines.push(`  innerDepth: ${quoted.innerDepth}`);
  if (quoted.unavailable) lines.push("  unavailable: true");
  return lines;
}

/** Per-post provenance, kept above the readable section rather than in prose. */
export function postFrontmatter(post: CapturedPost): string[] {
  const lines = ["---", `platform: ${post.platform}`, "author:", ...yamlAuthorLines("  ", post.author)];
  lines.push(`authorKey: ${yamlScalar(post.authorKey)}`);
  lines.push(`url: ${yamlScalar(post.url ?? "")}`);
  lines.push(`shareUrl: ${yamlScalar(post.shareUrl ?? "")}`);
  lines.push(`outboundUrl: ${yamlScalar(post.outboundUrl ?? "")}`);
  if (post.lang) lines.push(`lang: ${yamlScalar(post.lang)}`);
  if (post.durationSec != null) lines.push(`durationSec: ${Math.round(post.durationSec)}`);
  if (post.edited) lines.push("edited: true");
  if (post.description) lines.push(`description: ${yamlScalar(post.description)}`);
  if (post.translatedFrom) lines.push(`translatedFrom: ${yamlScalar(post.translatedFrom)}`);
  if (post.sourceText) lines.push(`sourceText: ${yamlScalar(post.sourceText)}`);
  if (post.topics?.length) lines.push(`topics: [${post.topics.map((topic) => yamlScalar(topic)).join(", ")}]`);
  if (post.source) lines.push(`source: ${yamlScalar(post.source)}`);
  if (post.audio) lines.push(`audio: ${yamlScalar(post.audio)}`);
  if (post.coauthors?.length) lines.push(`coauthors: [${post.coauthors.map((handle) => yamlScalar(handle)).join(", ")}]`);
  if (post.audience) lines.push(`audience: ${yamlScalar(post.audience)}`);
  if (post.location) lines.push(`location: ${yamlScalar(post.location)}`);
  if (post.linkPreview) {
    lines.push("linkPreview:");
    if (post.linkPreview.title) lines.push(`  title: ${yamlScalar(post.linkPreview.title)}`);
    if (post.linkPreview.description) lines.push(`  description: ${yamlScalar(post.linkPreview.description)}`);
    if (post.linkPreview.siteName) lines.push(`  siteName: ${yamlScalar(post.linkPreview.siteName)}`);
    if (post.linkPreview.image) lines.push(`  image: ${yamlScalar(post.linkPreview.image)}`);
  }
  if (post.subtype) lines.push(`subtype: ${post.subtype}`);
  if (post.articleTitle) lines.push(`articleTitle: ${yamlScalar(post.articleTitle)}`);
  if (post.flair) lines.push(`flair: ${yamlScalar(post.flair)}`);
  if (post.nsfw) lines.push("nsfw: true");
  if (post.spoiler) lines.push("spoiler: true");
  if (post.paywalled) lines.push("paywalled: true");
  if (post.pollOptions?.length) {
    lines.push("pollOptions:");
    for (const option of post.pollOptions) {
      lines.push(`  - text: ${yamlScalar(option.text)}`);
      if (option.points != null) lines.push(`    points: ${option.points}`);
    }
  }
  lines.push(`postedAt: ${yamlScalar(isoDate(post.postedAt))}`);
  if (post.postedLabel) lines.push(`postedLabel: ${yamlScalar(post.postedLabel)}`);
  lines.push(`capturedAt: ${yamlScalar(isoDate(post.capturedAt))}`);
  lines.push(`saved: ${post.saved ? "true" : "false"}`);
  lines.push(`tags: [${post.tags.map((tag) => yamlScalar(tag)).join(", ")}]`);
  lines.push(`stats: ${yamlStats(post.stats)}`);
  if (post.quoted) lines.push(...quotedFrontmatterLines(post.quoted));
  if (post.replyToPost) lines.push(...quotedFrontmatterLines(post.replyToPost, "replyToPost"));
  lines.push("images: not-downloaded", "---", "");
  return lines;
}

/**
 * The document-level frontmatter: what this file contains and what it does not.
 * Shape is deliberately stable (`exported`, `count`, `platform`, `images`) since
 * older exports and tests read it positionally.
 */
function documentFrontmatter(posts: CapturedPost[], scopeLabel?: string): string[] {
  const platforms = [...new Set(posts.map((post) => post.platform))];
  const platform = platforms.length === 1 ? platforms[0]! : "all";
  const lines = [
    "---",
    `exported: ${new Date().toISOString()}`,
    `count: ${posts.length}`,
    `platform: ${platform}`,
  ];
  const scope = scopeLabel?.trim();
  if (scope) lines.push(`scope: ${yamlScalar(scope)}`);
  lines.push("images: not-downloaded", "---", "");
  return lines;
}

function quotedBlock(quoted: QuotedRef, context: "quote" | "reply" = "quote"): string[] {
  const reply = context === "reply";
  const authorName = quoted.author?.name?.trim() || "Unknown";
  const handle = quoted.author?.handle?.trim();
  let attribution = escapeMarkdown(authorName);
  if (handle) attribution += ` (${escapeMarkdown(handle)})`;
  if (quoted.author?.url) attribution = `[${attribution}](${quoted.author.url})`;
  // Prefer the absolute timestamp: a relative "2 h" label is wrong the moment
  // the archive is read later. Fall back to the label when no time was stored.
  const when = isoDate(quoted.postedAt) || quoted.postedLabel;
  const meta = [attribution, when ? escapeMarkdown(when) : ""].filter(Boolean).join(" · ");

  const lines = [`> **${reply ? "Replying to" : "Quoted post"}** — ${meta}`];
  if (quoted.unavailable) {
    lines.push(">", "> _Original unavailable or deleted when captured._");
  }
  if (quoted.text) {
    lines.push(">");
    for (const line of quoted.text.split(/\r?\n/)) lines.push(line ? `> ${line}` : ">");
  }
  const media = quoted.media ?? [];
  for (const item of media.slice(0, 3)) {
    const label = item.kind === "image"
      ? reply ? "Reply image" : "Quoted image"
      : reply ? "Reply media" : "Quoted media";
    lines.push(">", `> ![${label}](${item.url})`);
  }
  if (media.length > 3) {
    lines.push(">", `> _+${media.length - 3} more media at the ${reply ? "replied-to post" : "quoted link"}_`);
  }
  if (quoted.url) {
    lines.push(">", `> [${reply ? "Open replied-to post" : "Open quoted post"}](${quoted.url})`);
  }
  return lines;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en").format(Math.trunc(value));
}

/** Seconds as a clock: 213 → 3:33, 3725 → 1:02:05. */
function formatSeconds(value: number): string {
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  return `${hours > 0 ? `${hours}:` : ""}${mm}:${String(seconds).padStart(2, "0")}`;
}

function statsLine(stats: PostStats): string {
  const parts: string[] = [];
  // A reaction breakdown keeps the platform's own words, so "Like <count> ·
  // Haha <count>" is more faithful than pretending every platform counts "likes".
  const breakdown = stats.reactionTypes?.length
    ? ` (${stats.reactionTypes.map((entry) => `${entry.label} ${formatNumber(entry.count)}`).join(" · ")})`
    : "";
  if (stats.reactions != null) parts.push(`${formatNumber(stats.reactions)} reactions${breakdown}`);
  else if (breakdown) parts.push(`reactions${breakdown}`);
  if (stats.comments != null) parts.push(`${formatNumber(stats.comments)} comments`);
  if (stats.shares != null) parts.push(`${formatNumber(stats.shares)} shares`);
  if (stats.reposts != null) parts.push(`${formatNumber(stats.reposts)} reposts`);
  if (stats.collects != null) parts.push(`${formatNumber(stats.collects)} collects`);
  if (stats.quotes != null) parts.push(`${formatNumber(stats.quotes)} quotes`);
  if (stats.views != null) parts.push(`${formatNumber(stats.views)} views`);
  if (stats.heat) parts.push(stats.heat);
  return parts.join(" · ");
}

/** The human-readable half of a post, without its YAML frontmatter. */
export function postMarkdownSection(post: CapturedPost): string[] {
  const author = post.author?.name || "Unknown";
  const lines: string[] = [`## ${escapeMarkdown(author)}`, ""];
  lines.push(`- **Platform:** ${platformLabel(post.platform, post.context)}`);
  if (post.author?.handle) lines.push(`- **Author:** ${post.author.handle}`);
  if (post.kind !== "unknown") lines.push(`- **Format:** ${post.kind}`);
  if (post.subtype) lines.push(`- **Subtype:** ${post.subtype}`);
  if (post.isAd) lines.push("- **Ad:** yes");
  if (post.isForum) lines.push("- **Group / forum:** yes");
  lines.push(`- **Media:** ${post.media.length > 0 ? `${post.media.length} item(s)` : "none"}`);
  lines.push(`- **Captured:** ${new Date(post.capturedAt).toLocaleString()}`);
  if (post.postedAt != null && Number.isFinite(post.postedAt)) {
    lines.push(`- **Posted:** ${new Date(post.postedAt).toLocaleString()}`);
  } else if (post.postedLabel) {
    lines.push(`- **Posted:** ${post.postedLabel}`);
  }
  const stats = post.stats ? statsLine(post.stats) : "";
  if (stats) lines.push(`- **Stats:** ${stats}`);
  const link = post.shareUrl ?? post.url;
  if (link) lines.push(`- **Original:** ${link}`);
  if (post.outboundUrl) lines.push(`- **Link:** ${post.outboundUrl}`);
  if (post.lang) lines.push(`- **Language:** ${post.lang}`);
  if (post.durationSec != null) lines.push(`- **Duration:** ${formatSeconds(post.durationSec)}`);
  if (post.edited) lines.push("- **Edited:** yes");
  if (post.author?.followersLabel) lines.push(`- **Author followers:** ${post.author.followersLabel}`);
  if (post.author?.verified) lines.push("- **Verified account:** yes");
  if (post.translatedFrom) lines.push(`- **Translated from:** ${post.translatedFrom}`);
  if (post.topics?.length) lines.push(`- **Topics:** ${post.topics.join(", ")}`);
  if (post.source) lines.push(`- **Posted via:** ${post.source}`);
  if (post.audio) lines.push(`- **Audio:** ${post.audio}`);
  if (post.coauthors?.length) lines.push(`- **Co-authors:** ${post.coauthors.join(", ")}`);
  if (post.audience) lines.push(`- **Audience:** ${post.audience}`);
  if (post.location) lines.push(`- **Location:** ${post.location}`);
  if (post.articleTitle) lines.push(`- **Article title:** ${post.articleTitle}`);
  if (post.flair) lines.push(`- **Flair:** ${post.flair}`);
  if (post.nsfw) lines.push("- **NSFW:** yes");
  if (post.spoiler) lines.push("- **Spoiler:** yes");
  if (post.paywalled) lines.push("- **Paywalled:** yes");
  if (post.linkPreview) {
    const preview = post.linkPreview;
    const label = [preview.title, preview.siteName].filter(Boolean).join(" — ");
    if (label) lines.push(`- **Link preview:** ${label}`);
  }
  if (post.context.sourceName) lines.push(`- **Seen in:** ${post.context.sourceName}`);
  if (post.tags.length > 0) lines.push(`- **Tags:** ${post.tags.join(", ")}`);
  if (post.saved) lines.push("- **Saved:** yes");
  lines.push("");
  if (post.text) {
    lines.push(post.text.trim());
    lines.push("");
  }
  if (post.pollOptions?.length) {
    lines.push("### Poll options", "");
    for (const option of post.pollOptions) {
      lines.push(`- ${option.text}${option.points != null ? ` — ${formatNumber(option.points)} points` : ""}`);
    }
    lines.push("");
  }
  if (post.description) {
    lines.push("### Description", "", post.description.trim(), "");
  }
  if (post.linkPreview?.description) {
    lines.push("### Link preview description", "", post.linkPreview.description.trim(), "");
  }
  if (post.sourceText) {
    lines.push("### Original text", "", post.sourceText.trim(), "");
  }
  if (post.quoted) {
    lines.push(...quotedBlock(post.quoted));
    lines.push("");
  }
  if (post.replyToPost) {
    lines.push(...quotedBlock(post.replyToPost, "reply"));
    lines.push("");
  }
  for (const media of post.media) {
    const label = media.kind === "image" ? "Image" : "Media";
    lines.push(`![${label}](${media.url})`);
    lines.push("");
  }
  lines.push("---", "");
  return lines;
}

/** A single post as a standalone Markdown document (frontmatter + body). */
export function postToMarkdown(post: CapturedPost): string {
  return [...postFrontmatter(post), ...postMarkdownSection(post)].join("\n");
}

/**
 * Render a Markdown archive.
 *
 * The document opens with YAML frontmatter (exported, count, platform,
 * images: not-downloaded, plus an optional scope label) and every post carries
 * its own metadata block before the human-readable section. Media are URL
 * references only: Aftersee never downloads or archives image files, so the
 * frontmatter records that explicitly.
 *
 * `scopeLabel` is purely informational. Callers that export the whole library
 * can omit it; callers that export a filtered view should pass a short label
 * (for example `current view · X`) so the file says what it contains. The
 * filename still comes from {@link exportFilename}.
 */
function archiveMarkdownPieces(posts: CapturedPost[], scopeLabel?: string): string[] {
  const now = new Date();
  const lines: string[] = [
    ...documentFrontmatter(posts, scopeLabel),
    "# Aftersee archive",
    "",
    `Exported ${now.toLocaleString()} · ${posts.length} saved observations`,
    "",
    "> Text and metadata were captured from the live feed at the time shown.",
    "> Images are not downloaded. Media links point at the platform's CDN and may expire.",
    "",
  ];

  for (const post of posts) {
    lines.push(...postFrontmatter(post));
    lines.push(...postMarkdownSection(post));
  }

  return lines;
}

export function archiveToMarkdown(posts: CapturedPost[], scopeLabel?: string): string {
  return archiveMarkdownPieces(posts, scopeLabel).join("\n");
}

/**
 * The same Markdown as {@link archiveToMarkdown}, already as Blob parts. Large
 * exports can go straight to a download without building one giant joined
 * string (and the extra UTF-8 copy that `new Blob([string])` would make).
 */
export function archiveMarkdownBlob(posts: CapturedPost[], scopeLabel?: string): Blob {
  // Same separators as archiveToMarkdown's `.join("\n")`, kept as Blob parts
  // so the whole Markdown is never assembled into one giant string.
  const pieces = archiveMarkdownPieces(posts, scopeLabel);
  return new Blob(
    pieces.flatMap((piece, index) => (index === 0 ? [piece] : ["\n", piece])),
    { type: "text/markdown;charset=utf-8" },
  );
}

/* ------------------------------------------------------------------ */
/* Everything (ZIP) archive                                            */
/* ------------------------------------------------------------------ */

export interface EverythingArchiveInput extends ArchiveExtras {
  posts: CapturedPost[];
  /** Informational label recorded in README.txt, e.g. "all posts". */
  scopeLabel?: string;
  /** Injectable clock, for deterministic tests. */
  now?: Date;
}

/** One Markdown file per post: `posts/<date>-<platform>-<safe id>.md`. */
export function postMarkdownFilename(post: CapturedPost): string {
  const stamp = (isoDate(post.postedAt ?? post.capturedAt) || isoDate(post.capturedAt)).slice(0, 10) || "undated";
  const platform = post.platform || "web";
  const rawId = (post.externalId || post.id || "").normalize("NFKC");
  const safeId =
    rawId
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^[-._]+|[-._]+$/g, "")
      .slice(0, 60) || hashString(post.id);
  return `posts/${stamp}-${platform}-${safeId}.md`;
}

/** Add a numeric suffix when two posts sanitise to the same file name. */
function uniqueEntryName(name: string, used: Set<string>): string {
  let candidate = name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${counter}${extension}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

function jsonSidecar(format: string, key: string, items: unknown[], exportedAt: string): string {
  return `{\n  "format": ${JSON.stringify(format)},\n  "version": ${ARCHIVE_VERSION},\n  "exportedAt": ${JSON.stringify(exportedAt)},\n  "count": ${items.length},\n${jsonArray(key, items)}\n}\n`;
}

function everythingReadme(input: EverythingArchiveInput, exportedAt: string): string {
  const posts = input.posts.length;
  const profiles = input.profiles?.length ?? 0;
  const collections = input.collections?.length ?? 0;
  const searches = input.savedSearches?.length ?? 0;
  const scope = input.scopeLabel?.trim();
  const lines = [
    "Aftersee — Everything archive",
    "================================",
    "",
    `Exported: ${exportedAt}`,
    ...(scope ? [`Scope: ${scope}`] : []),
    `Contents: ${formatNumber(posts)} posts, ${formatNumber(profiles)} profiles, ${formatNumber(collections)} collections, ${formatNumber(searches)} saved searches`,
    "",
    "What is in this ZIP",
    "-------------------",
    "posts/<date>-<platform>-<id>.md  one Markdown file per post (YAML frontmatter + body)",
    "profiles.json                    authors tracked locally (handle, URL, visit counts)",
    "collections.json                 named, ordered sets of post ids",
    "searches.json                    saved searches (query + filter state)",
    "archive.json                     the complete JSON archive (posts, sidecars and local state) — use this to restore",
    "README.txt                       this file",
    "",
    "What is not here",
    "----------------",
    "Image and video bytes are not archived. Media are URL references captured at",
    "the time of the post; platform CDN links may expire. Nothing in this archive",
    "was uploaded anywhere: it was assembled in the browser on this device.",
    "",
    "How to restore",
    "--------------",
    "1. Open Aftersee → Settings → Import archive.",
    "2. Choose this .zip archive itself, or archive.json after unzipping.",
    "   The importer reads archive.json out of the .zip; individual Markdown",
    "   files are for reading and archiving elsewhere and cannot be imported.",
    "",
  ];
  return lines.join("\n");
}

/**
 * The "Everything" archive as ZIP parts. Exposed separately so the UI can show
 * a file count/size preview or upload the same parts somewhere else; most
 * callers want {@link buildEverythingZip}.
 */
export function buildEverythingParts(input: EverythingArchiveInput): ZipPart[] {
  const now = input.now ?? new Date();
  const exportedAt = now.toISOString();
  const profiles = input.profiles ?? [];
  const collections = input.collections ?? [];
  const savedSearches = input.savedSearches ?? [];
  const meta = input.meta ?? [];
  const parts: ZipPart[] = [
    { name: "README.txt", data: everythingReadme(input, exportedAt), mtime: now },
  ];

  const used = new Set<string>();
  for (const post of input.posts) {
    const name = uniqueEntryName(postMarkdownFilename(post), used);
    parts.push({ name, data: postToMarkdown(post), mtime: safeDate(post.capturedAt, now) });
  }

  parts.push({ name: "profiles.json", data: jsonSidecar("aftersee-profiles", "profiles", profiles, exportedAt), mtime: now });
  parts.push({
    name: "collections.json",
    data: jsonSidecar("aftersee-collections", "collections", collections, exportedAt),
    mtime: now,
  });
  parts.push({
    name: "searches.json",
    data: jsonSidecar("aftersee-searches", "savedSearches", savedSearches, exportedAt),
    mtime: now,
  });
  parts.push({
    name: "archive.json",
    data: archiveJsonBlob(input.posts, { profiles, collections, savedSearches, meta }),
    mtime: now,
  });

  return parts;
}

/** Build the portable "Everything (ZIP)" archive as a Blob. */
export function buildEverythingZip(input: EverythingArchiveInput): Promise<Blob> {
  return buildZip(buildEverythingParts(input), input.now ?? new Date());
}

/* ------------------------------------------------------------------ */
/* Parsing / import                                                    */
/* ------------------------------------------------------------------ */

/**
 * Shown when a Markdown export (one post per file, or the whole archive's
 * Markdown) is offered to the importer. Only the JSON envelope is lossless.
 */
export const MARKDOWN_IMPORT_MESSAGE =
  "Markdown exports are view-only. Import a JSON archive or an encrypted .skbk backup instead.";

/** True for a Aftersee Markdown export (YAML frontmatter or archive heading). */
export function looksLikeMarkdownExport(raw: string): boolean {
  const head = raw.slice(0, 500).trimStart();
  return /^---\r?\n/.test(head) || /^#\s+Aftersee archive/i.test(head);
}

function unwrapArchivePayload(raw: string): Record<string, unknown> {
  if (looksLikeMarkdownExport(raw)) throw new Error(MARKDOWN_IMPORT_MESSAGE);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("That file is not valid JSON.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("That file is not an Aftersee archive.");
  }
  return parsed as Record<string, unknown>;
}

function isCapturedPost(value: unknown): value is CapturedPost {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<CapturedPost>;
  return typeof candidate.id === "string" && candidate.id.includes(":") && typeof candidate.text === "string";
}

function isStoredProfile(value: unknown): value is CapturedProfile {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<CapturedProfile>;
  return typeof candidate.id === "string" && typeof candidate.handle === "string" && typeof candidate.name === "string";
}

function isStoredCollection(value: unknown): value is Collection {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<Collection>;
  return typeof candidate.id === "string" && typeof candidate.name === "string" && Array.isArray(candidate.postIds);
}

function isStoredSearch(value: unknown): value is SavedSearch {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<SavedSearch>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    !!candidate.filters &&
    typeof candidate.filters === "object"
  );
}

/**
 * Parse an Aftersee archive envelope. Missing sidecars are empty; invalid
 * sidecar records are dropped rather than failing the whole import.
 */
export function parseArchiveFile(raw: string): ArchiveFile {
  const record = unwrapArchivePayload(raw);
  if (record.format !== ARCHIVE_FORMAT || record.version !== ARCHIVE_VERSION) {
    throw new Error("Unsupported Aftersee archive format.");
  }
  const list = Array.isArray(record.posts) ? (record.posts as unknown[]) : null;

  if (!list) throw new Error("No posts array found in this file.");
  if (list.length > MAX_IMPORT_POSTS) throw new Error("That archive has too many posts to import at once.");

  const posts = list.filter(isCapturedPost);
  if (posts.length === 0) throw new Error("The file contained no usable posts.");

  const profiles = Array.isArray(record.profiles) ? record.profiles.filter(isStoredProfile) : [];
  const collections = Array.isArray(record.collections) ? record.collections.filter(isStoredCollection) : [];
  const savedSearches = Array.isArray(record.savedSearches)
    ? record.savedSearches.filter(isStoredSearch)
    : [];
  const meta = normalizeMetaEntries(record.meta);

  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    exportedAt: typeof record.exportedAt === "string" ? record.exportedAt : new Date().toISOString(),
    count: posts.length,
    counts: {
      posts: posts.length,
      profiles: profiles.length,
      collections: collections.length,
      savedSearches: savedSearches.length,
      meta: meta.length,
    },
    posts,
    profiles,
    collections,
    savedSearches,
    meta,
  };
}

/* ------------------------------------------------------------------ */
/* Download helpers                                                    */
/* ------------------------------------------------------------------ */

/**
 * How long an object URL stays alive after its anchor was clicked. Revoking
 * synchronously can cancel a large download before Chrome has taken the blob;
 * keeping it forever leaks the whole archive in memory. 30s is long enough for
 * the download to start even for very large archives.
 */
export const DOWNLOAD_REVOKE_MS = 30_000;

/** Object URLs waiting for their delayed revoke, so a failed click never leaks one. */
const pendingDownloads = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleRevoke(url: string): void {
  const existing = pendingDownloads.get(url);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    pendingDownloads.delete(url);
    try {
      URL.revokeObjectURL(url);
    } catch {
      // The page may be going away; there is nothing left to revoke.
    }
  }, DOWNLOAD_REVOKE_MS);
  // Do not keep a short-lived process alive just to revoke the URL.
  (timer as unknown as { unref?: () => void }).unref?.();
  pendingDownloads.set(url, timer);
}

/**
 * Download a Blob through a temporary object URL. The anchor is always removed
 * and the URL always scheduled for revoke — even when `click()` throws or the
 * document has no body (then the document element is used as the host).
 */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    const host = document.body ?? document.documentElement;
    host.appendChild(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
  } finally {
    scheduleRevoke(url);
  }
}

export function downloadText(filename: string, text: string, mime = "application/json"): void {
  downloadBlob(filename, new Blob([text], { type: `${mime};charset=utf-8` }));
}

/** Stable dated filename (unchanged across exports): `<prefix>-<YYYY-MM-DD>.<extension>`. */
export function exportFilename(prefix: string, extension: string): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `${prefix}-${stamp}.${extension}`;
}
