import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { authorInitials } from "@/lib/author";
import { mediaForDisplay } from "@/lib/media";
import type { CapturedPost, CaptureQuality, Platform, QuotedRef } from "@/lib/types";
import { platformLabel } from "@/lib/platforms";
import { getLocale, useLocale, type LocaleContext } from "@/lib/i18n";
import { PlatformChip } from "@/lib/ui/PlatformChip";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BookmarkFilledIcon,
  BookmarkIcon,
  ChevronDownIcon,
  CloseIcon,
  ExternalIcon,
  LinkIcon,
  ShareIcon,
} from "@/lib/ui/icons";
import { archiveToMarkdown, downloadText, exportFilename } from "@/lib/export";
import { formatDateTime, formatDuration } from "@/lib/time";
import { kindLabel, statLabel, surfaceLabel } from "./helpers";
import { useAgo, useMediaQuery } from "@/lib/ui/hooks";
import { safeHttpUrl, safeImageSrc } from "@/lib/url";
import { MediaUnavailable } from "./MediaFallback";
import { getSnapshot } from "@/lib/db";
import "./drawer-templates.css";

/**
 * Compact engagement count: "1.2K" in English, "1.2萬 / 1.2万" in Chinese.
 * `lib/time.formatCount` hard-codes the English "k", so stats get their own
 * locale-aware formatter instead of a second English-only format. Read the
 * Aftersee locale explicitly: `undefined` would follow the browser language,
 * so a zh-Hant UI would show the Simplified 万 suffix when the browser is zh-CN.
 */
export function formatStatValue(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value < 1000) return String(Math.round(value));
  try {
    return new Intl.NumberFormat(getLocale(), { notation: "compact", maximumFractionDigits: 1 }).format(value);
  } catch {
    return String(Math.round(value));
  }
}

/** Full, grouped count for hover tooltips: 12,345. */
export function formatStatFull(value: number): string {
  try {
    return new Intl.NumberFormat(getLocale()).format(value);
  } catch {
    return String(value);
  }
}

/**
 * Aspect ratio (width / height) for a media tile, or null when the stored
 * dimensions are missing or unusable. Reject zero/negative/NaN values instead
 * of producing an infinite or collapsed box, and clamp absurd ratios (e.g. a
 * corrupt 1 × 10000 record) so one tile can't turn into a screen-high strip.
 */
export function mediaAspectRatio(width?: number | null, height?: number | null): number | null {
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0) return null;
  const ratio = width / height;
  const clamped = Math.min(2.5, Math.max(0.5, ratio));
  return Math.round(clamped * 10000) / 10000;
}

/** Seconds as a clock: 213 → 3:33, 3725 → 1:02:05. */
function clockFromSeconds(value: number): string {
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  return `${hours > 0 ? `${hours}:` : ""}${mm}:${String(seconds).padStart(2, "0")}`;
}

const STAT_LABELS = [
  ["views", "views"],
  ["reactions", "reactions"],
  ["comments", "comments"],
  ["shares", "shares"],
  ["reposts", "reposts"],
  ["collects", "collects"],
] as const;

/**
 * Reaction names are captured in the language of the page they came from.
 * On a zh-Hant UI, script-normalise the known Simplified-Chinese labels so a
 * Zhihu/Facebook reaction breakdown doesn't leak 简体 into the Traditional
 * interface. Stored reaction labels are evidence and stay untouched; this map
 * is presentation-only, and unknown labels pass through as captured.
 */
const REACTION_LABELS_ZH_HANT: Readonly<Record<string, string>> = {
  赞同: "贊同",
  喜欢: "喜歡",
  感谢: "感謝",
  点赞: "點讚",
  赞: "讚",
  爱心: "愛心",
  关心: "關心",
  关怀: "關懷",
  伤心: "傷心",
  愤怒: "憤怒",
  生气: "生氣",
  感动: "感動",
  转发: "轉發",
  评论: "評論",
};

function displayReactionLabel(label: string): string {
  if (getLocale() !== "zh-Hant") return label;
  return REACTION_LABELS_ZH_HANT[label] ?? label;
}

export interface StatEntry {
  key: string;
  label: string;
  value: number;
  /** Per-type reaction breakdown ("Like <count> · Haha <count>"), when recorded. */
  detail?: string;
}

/** Present stats in a stable order; absent or nonsense counts are skipped. */
export function statEntries(post: CapturedPost): StatEntry[] {
  const stats = post.stats;
  if (!stats) return [];
  const out: StatEntry[] = [];
  for (const [key, label] of STAT_LABELS) {
    const value = stats[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      const entry: StatEntry = { key, label: statLabel(key) || label, value };
      if (key === "reactions") {
        const types = stats.reactionTypes ?? [];
        if (types.length > 0) {
          // Platforms like Zhihu report the headline as one reaction type
          // ("赞同 310") and list the same number again alongside the other
          // types. Promote that type to the headline and show only the rest
          // after it, instead of printing 310 twice.
          const headline = types.find((type) => type.count === value);
          if (headline) entry.label = displayReactionLabel(headline.label);
          const rest = headline ? types.filter((type) => type !== headline) : types;
          if (rest.length > 0) {
            entry.detail = rest
              .map((type) => `${displayReactionLabel(type.label)} ${formatStatValue(type.count)}`)
              .join(" · ");
          }
        }
      }
      out.push(entry);
    }
  }
  return out;
}

/**
 * Derived honesty check: a card with no permalink and no author/caption should
 * read as sparse instead of pretending to be a complete record.
 */
function captureQuality(post: CapturedPost, t: LocaleContext["t"]): { level: CaptureQuality; notes: string[] } {
  const hasUrl = Boolean(safeHttpUrl(post.url));
  const hasAuthor = post.author.name.trim().length > 0;
  const hasText = post.text.trim().length > 0;
  const notes: string[] = [];
  if (!hasUrl) notes.push(t("library.quality.noPermalink"));
  if (!hasAuthor) notes.push(t("library.quality.noAuthor"));
  if (!hasText) notes.push(t("library.quality.noText"));
  const level: CaptureQuality =
    hasUrl && hasAuthor && hasText && post.idQuality === "canonical"
      ? "full"
      : !hasUrl && (!hasAuthor || !hasText)
        ? "sparse"
        : "partial";
  return { level, notes };
}

/** Host + path for the outbound-link row, without the scheme. */
function outboundLabel(raw: string): string {
  try {
    const url = new URL(raw);
    const path = url.pathname === "/" ? "" : url.pathname;
    const label = `${url.host}${path}`;
    return label.length > 72 ? `${label.slice(0, 69)}…` : label;
  } catch {
    return raw;
  }
}

/**
 * Best-effort permalink when the snapshot kept only an external id. Limited to
 * platforms whose id-to-URL grammar is stable; anything else stays unlinked
 * rather than guessing a broken address.
 */
function quotedLink(platform: Platform, externalId: string): string | null {
  if (!/^[\w-]{1,64}$/.test(externalId)) return null;
  const clean = platform === "reddit" ? externalId.replace(/^t3_/, "") : externalId;
  const id = encodeURIComponent(clean);
  switch (platform) {
    case "x":
      return `https://x.com/i/status/${id}`;
    case "hackernews":
      return `https://news.ycombinator.com/item?id=${id}`;
    case "youtube":
      return `https://www.youtube.com/watch?v=${id}`;
    case "weibo":
      return `https://m.weibo.cn/detail/${id}`;
    case "reddit":
      return `https://www.reddit.com/comments/${id}`;
    case "xiaohongshu":
      return `https://www.xiaohongshu.com/explore/${id}`;
    case "instagram":
      return clean.length >= 5 ? `https://www.instagram.com/p/${id}/` : null;
    case "douyin":
      return /^\d{5,25}$/.test(clean) ? `https://www.douyin.com/video/${id}` : null;
    default:
      return null;
  }
}

/** The immediate post a reply answers, read from its exact-ID snapshot. */
function ReplyParentCard({ reference }: { reference: QuotedRef }) {
  const { t } = useLocale();
  const textId = useId();
  const [expanded, setExpanded] = useState(false);
  const [avatarBroken, setAvatarBroken] = useState(false);
  const [mediaBroken, setMediaBroken] = useState<Record<string, boolean>>({});
  const [mediaRatios, setMediaRatios] = useState<Record<string, number>>({});
  const avatarUrl = !avatarBroken ? safeHttpUrl(reference.author.avatar) : undefined;
  const handle = reference.author.handle?.replace(/^@/, "").trim() || null;
  const date = reference.postedAt != null ? formatDateTime(reference.postedAt) : reference.postedLabel || null;
  const dateTime = reference.postedAt != null ? new Date(reference.postedAt).toISOString() : undefined;
  const body = (reference.text ?? "").trim();
  const media = mediaForDisplay(reference.media ?? []).slice(0, 3);
  const canExpand = body.length > 200 || body.split("\n").length > 8;
  const openUrl =
    safeHttpUrl(reference.url) ??
    (reference.externalId ? quotedLink(reference.platform, reference.externalId) : null) ??
    undefined;
  return (
    <section className="quoted-card reply-parent-card" aria-label={t("library.replyParent.label")}>
      <div className="quoted-head">
        <span className="quoted-label">{t("library.replyParent.label")}</span>
        <PlatformChip platform={reference.platform} compact withLabel={false} />
        {reference.unavailable ? <span className="quoted-flag">{t("library.quoted.unavailable")}</span> : null}
      </div>
      {reference.unavailable ? (
        <p className="quoted-unavailable">{t("library.quoted.deleted")}</p>
      ) : (
        <>
          <div className="quoted-author">
            {avatarUrl ? (
              <img
                className="quoted-avatar"
                src={avatarUrl}
                alt=""
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setAvatarBroken(true)}
              />
            ) : (
              <span className="quoted-avatar quoted-avatar--fallback" aria-hidden="true">
                {authorInitials(reference.author.name)}
              </span>
            )}
            <div className="quoted-identity">
              <span className="quoted-name">{reference.author.name || t("library.quoted.unknownAuthor")}</span>
              {handle ? <span className="quoted-handle">@{handle}</span> : null}
              {date ? (
                <time className="quoted-date" dateTime={dateTime}>
                  {date}
                </time>
              ) : null}
            </div>
          </div>
          {body ? (
            <p className={`quoted-text${expanded ? " is-expanded" : ""}`} id={textId}>
              {body}
            </p>
          ) : (
            <p className="quoted-text quoted-text--muted">{t("library.quoted.noCaption")}</p>
          )}
          {canExpand ? (
            <button
              type="button"
              className="link-btn quoted-expand"
              aria-expanded={expanded}
              aria-controls={textId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? t("library.quoted.showLess") : t("library.quoted.showMore")}
            </button>
          ) : null}
          {media.length > 0 ? (
            <div className={`quoted-media quoted-media--${media.length}`}>
              {media.map((item, index) => {
                const key = `${item.url}-${index}`;
                const src = safeImageSrc(item.url);
                const failed = Boolean(mediaBroken[key]) || !src;
                const ratio = mediaAspectRatio(item.width, item.height) ?? mediaRatios[key] ?? null;
                const style = ratio ? { aspectRatio: `${ratio}` } : undefined;
                const image = failed ? (
                  <MediaUnavailable compact note={t("library.media.failedNote")} />
                ) : (
                  <img
                    src={src}
                    alt={item.alt ?? ""}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onLoad={(event) => {
                      const loaded = mediaAspectRatio(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight);
                      if (loaded == null) return;
                      setMediaRatios((current) => (current[key] === loaded ? current : { ...current, [key]: loaded }));
                    }}
                    onError={() => setMediaBroken((current) => ({ ...current, [key]: true }))}
                  />
                );
                return (
                  <span className={`quoted-media-tile${failed ? " media-tile--unavailable" : ""}`} key={key} style={style}>
                    {image}
                  </span>
                );
              })}
            </div>
          ) : null}
          {openUrl ? (
            <a className="link-btn quoted-open" href={openUrl} target="_blank" rel="noreferrer">
              {t("library.replyParent.open")} <span aria-hidden="true">↗</span>
            </a>
          ) : null}
        </>
      )}
    </section>
  );
}

export default function PostDrawer({
  post,
  onClose,
  onToggleSave,
  onSaveTags,
  availableTags,
  onDelete,
  onFilterAuthor,
  onToast,
  quotedByCount,
  onShowQuotedBy,
  position,
  onPrevious,
  onNext,
}: {
  post: CapturedPost;
  onClose: () => void;
  onToggleSave: (post: CapturedPost) => void;
  onSaveTags: (post: CapturedPost, tags: string[]) => void;
  /** Existing tags offered as suggestions in the tag editor. */
  availableTags?: string[];
  onDelete: (post: CapturedPost) => void;
  onFilterAuthor?: (post: CapturedPost) => void;
  onToast: (message: string) => void;
  /** How many kept posts quote this one. Computed by the caller. */
  quotedByCount?: number;
  /** Filter the library down to the posts that quote this one. */
  onShowQuotedBy?: (postId: string) => void;
  /** Place of this post in the visible list, for ← → navigation. */
  position?: { index: number; total: number };
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const ago = useAgo();
  const { t } = useLocale();
  // Wide windows get the Outlook-style reading pane: the list stays visible
  // on the left, so there is no dimming backdrop and the page keeps scrolling.
  const docked = useMediaQuery("(min-width: 1180px)");
  const [tagDraft, setTagDraft] = useState("");
  // The drawer sees the updated `post` only after the library finishes the
  // write. Keep composed tags locally so two quick edits build on each other
  // instead of both starting from the stale prop.
  const [tagOverride, setTagOverride] = useState<{ id: string; tags: string[] } | null>(null);
  const [tagFocused, setTagFocused] = useState(false);
  const [tagActiveIndex, setTagActiveIndex] = useState(-1);
  const tagEditorRef = useRef<HTMLDivElement>(null);
  const tagListId = useId();
  const [quotedExpanded, setQuotedExpanded] = useState(false);
  // Remote media can fail at any time (CDN blocked / expired link). Remember
  // which tiles errored so each one swaps to an honest "couldn't load" mark
  // instead of an empty beige box or a broken-image glyph.
  const [brokenMedia, setBrokenMedia] = useState<Record<string, boolean>>({});
  const [avatarBroken, setAvatarBroken] = useState(false);
  const [quotedAvatarBroken, setQuotedAvatarBroken] = useState(false);
  const [quotedMediaBroken, setQuotedMediaBroken] = useState<Record<string, boolean>>({});
  // Local frame snapshots are the last-resort fallback when a remote image
  // URL stops resolving. Object URLs live only for this opened post.
  const [snapshotMedia, setSnapshotMedia] = useState<Record<string, string>>({});
  const [quotedSnapshotMedia, setQuotedSnapshotMedia] = useState<Record<string, string>>({});
  const snapshotUrlsRef = useRef<string[]>([]);
  const snapshotPendingRef = useRef<Set<string>>(new Set());
  const snapshotOwnerRef = useRef(post.id);
  snapshotOwnerRef.current = post.id;
  // Many stored media refs predate width/height capture. Once an image loads,
  // its natural dimensions tell us the real ratio so the tile can stop
  // cropping it, while the CSS defaults hold the layout steady until then.
  const [mediaRatios, setMediaRatios] = useState<Record<string, number>>({});
  const [quotedMediaRatios, setQuotedMediaRatios] = useState<Record<string, number>>({});
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const tags = tagOverride?.id === post.id ? tagOverride.tags : post.tags;
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const drawerScrollRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const media = mediaForDisplay(post.media);
  const detailsId = `drawer-details-${post.id}`;
  const menuId = `drawer-menu-${post.id}`;

  function loadSnapshotSource(snapshotKey: string, tileKey: string, quotedTile: boolean): void {
    const pendingKey = `${quotedTile ? "quoted" : "media"}:${tileKey}`;
    if (snapshotPendingRef.current.has(pendingKey)) return;
    snapshotPendingRef.current.add(pendingKey);
    const ownerId = snapshotOwnerRef.current;
    void getSnapshot(snapshotKey)
      .then((record) => {
        if (snapshotOwnerRef.current !== ownerId) return;
        if (!record || !(record.bytes instanceof Blob)) throw new Error("snapshot not available");
        const url = URL.createObjectURL(record.bytes);
        snapshotUrlsRef.current.push(url);
        if (quotedTile) setQuotedSnapshotMedia((current) => ({ ...current, [tileKey]: url }));
        else setSnapshotMedia((current) => ({ ...current, [tileKey]: url }));
      })
      .catch(() => {
        if (snapshotOwnerRef.current !== ownerId) return;
        if (quotedTile) setQuotedMediaBroken((current) => ({ ...current, [tileKey]: true }));
        else setBrokenMedia((current) => ({ ...current, [tileKey]: true }));
      });
  }

  useEffect(
    () => () => {
      for (const url of snapshotUrlsRef.current) URL.revokeObjectURL(url);
      snapshotUrlsRef.current = [];
    },
    [],
  );

  // Latest handlers for the document-level key listener, without re-running
  // the focus/scroll effect on every parent render.
  const live = useRef({ onClose, onPrevious, onNext });
  live.current = { onClose, onPrevious, onNext };

  // A different post can be opened without unmounting the drawer.
  useEffect(() => {
    if (drawerScrollRef.current) drawerScrollRef.current.scrollTop = 0;
    setQuotedExpanded(false);
    for (const url of snapshotUrlsRef.current) URL.revokeObjectURL(url);
    snapshotUrlsRef.current = [];
    snapshotPendingRef.current.clear();
    setSnapshotMedia({});
    setQuotedSnapshotMedia({});
    setBrokenMedia({});
    setAvatarBroken(false);
    setQuotedAvatarBroken(false);
    setQuotedMediaBroken({});
    setMediaRatios({});
    setQuotedMediaRatios({});
    setDetailsOpen(false);
    setMenuOpen(false);
    setTagOverride(null);
    setTagDraft("");
    setTagFocused(false);
    setTagActiveIndex(-1);
  }, [post.id]);

  // Once the stored row catches up with the optimistic tags, go back to
  // rendering straight from the single source of truth.
  useEffect(() => {
    if (!tagOverride) return;
    if (tagOverride.id !== post.id) {
      setTagOverride(null);
      return;
    }
    const confirmed =
      tagOverride.tags.length === post.tags.length &&
      tagOverride.tags.every((tag, index) => tag === post.tags[index]);
    if (confirmed) setTagOverride(null);
  }, [post.id, post.tags, tagOverride]);

  useEffect(() => {
    openerRef.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();

    const background = [document.querySelector(".sidebar"), document.querySelector(".main")];
    if (!docked) {
      // Modal on narrow windows: keep assistive tech inside the dialog.
      for (const element of background) element?.setAttribute("aria-hidden", "true");
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        live.current.onClose();
        return;
      }
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target?.closest("input, textarea, select, [contenteditable='true']"));
      if (!typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        // ↑ / ↓ follow the list order (previous above, next below). ← / → stay
        // as a convenience alias for anyone who expects a reading-pane arrow.
        const step =
          event.key === "ArrowUp" || event.key === "ArrowLeft"
            ? live.current.onPrevious
            : event.key === "ArrowDown" || event.key === "ArrowRight"
              ? live.current.onNext
              : undefined;
        if (step) {
          event.preventDefault();
          step();
          return;
        }
      }
      // A docked reading pane is not a modal: Tab moves freely to the list.
      if (docked || event.key !== "Tab" || !drawerRef.current) return;
      const focusables = Array.from(
        drawerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null || element === document.activeElement);
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    if (!docked) document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
      for (const element of background) element?.removeAttribute("aria-hidden");
      openerRef.current?.focus?.();
    };
  }, [docked]);

  // The "More…" menu is a non-modal popup: Esc closes only the menu (not the
  // drawer above it), outside clicks dismiss it, and focus starts on an item.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: Event) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || menuButtonRef.current?.contains(target))) return;
      setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
  }, [menuOpen]);

  const addTag = (raw = tagDraft) => {
    const value = raw.trim().replace(/^#/, "").slice(0, 32);
    if (!value) return;
    const folded = value.toLocaleLowerCase();
    const existing = [...(availableTags ?? []), ...tags].find(
      (tag) => tag.toLocaleLowerCase() === folded,
    );
    const nextTag = existing ?? value;
    if (tags.includes(nextTag)) {
      setTagDraft("");
      setTagActiveIndex(-1);
      return;
    }
    const nextTags = [...tags, nextTag];
    setTagOverride({ id: post.id, tags: nextTags });
    onSaveTags(post, nextTags);
    setTagDraft("");
    setTagActiveIndex(-1);
  };

  const removeTag = (tag: string) => {
    const nextTags = tags.filter((item) => item !== tag);
    setTagOverride({ id: post.id, tags: nextTags });
    onSaveTags(post, nextTags);
  };

  const tagQuery = tagDraft.trim().replace(/^#/, "").slice(0, 32);
  const tagNeedle = tagQuery.toLocaleLowerCase();
  const tagMatches = (availableTags ?? [])
    .filter(
      (tag) =>
        !tags.includes(tag) &&
        (tagNeedle.length === 0 || tag.toLocaleLowerCase().includes(tagNeedle)),
    )
    .slice(0, 8);
  const tagExists = [...(availableTags ?? []), ...tags].some(
    (tag) => tag.toLocaleLowerCase() === tagNeedle,
  );
  const tagChoices: Array<{ tag: string; create: boolean }> = tagMatches.map((tag) => ({
    tag,
    create: false,
  }));
  if (tagQuery.length > 0 && !tagExists) tagChoices.push({ tag: tagQuery, create: true });
  const tagSuggestionsOpen = tagFocused && tagChoices.length > 0;
  const activeTagIndex =
    tagSuggestionsOpen && tagActiveIndex >= 0 && tagActiveIndex < tagChoices.length
      ? tagActiveIndex
      : -1;

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(t("library.copy.copied", { label }));
    } catch {
      onToast(t("library.copy.unavailable"));
    }
  };

  const observedUrl = safeHttpUrl(post.url);
  // Copying/sharing uses the clean link; opening keeps the exact observed URL.
  const shareUrl = safeHttpUrl(post.shareUrl) ?? observedUrl;
  // A few rows only carry the cleaned share link. Prefer the exact permalink
  // when both exist, but don't drop the open action when only shareUrl remains.
  const postUrl = observedUrl ?? safeHttpUrl(post.shareUrl);
  const authorUrl = safeHttpUrl(post.author.url);
  const avatarUrl = !avatarBroken ? safeHttpUrl(post.author.avatar) : undefined;
  const outboundUrl = safeHttpUrl(post.outboundUrl);
  const stats = statEntries(post);
  const quality = captureQuality(post, t);
  const quotedByTotal = quotedByCount ?? 0;
  const showQuotedBy = quotedByTotal > 0 && onShowQuotedBy != null;

  const sharePost = async () => {
    const url = shareUrl ?? postUrl;
    if (!url) return;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: post.author.name || t("library.title"), url });
        return;
      } catch (error) {
        // The user closed the native share sheet — that is not a failure.
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    await copy(url, t("library.copy.link"));
  };

  const quoted = post.quoted ?? null;
  const quotedAvatarUrl = quoted && !quotedAvatarBroken ? safeHttpUrl(quoted.author.avatar) : undefined;
  const quotedHandle = quoted?.author.handle?.replace(/^@/, "").trim() || null;
  const quotedDate = quoted?.postedAt != null ? formatDateTime(quoted.postedAt) : quoted?.postedLabel || null;
  const quotedDateTime = quoted?.postedAt != null ? new Date(quoted.postedAt).toISOString() : undefined;
  const quotedText = (quoted?.text ?? "").trim();
  const quotedMedia = quoted ? mediaForDisplay(quoted.media ?? []).slice(0, 3) : [];
  // The CSS clamp is 8 lines; anything long enough to reach it at narrow
  // drawer widths (~300px) must keep an escape hatch. 200 chars is safely
  // under 8 lines at 360px but well past the clamp on desktop, where the
  // toggle simply unclamps a shorter block.
  const quotedCanExpand = quotedText.length > 200 || quotedText.split("\n").length > 8;
  const quotedOpenUrl = quoted
    ? (safeHttpUrl(quoted.url) ?? (quoted.externalId ? quotedLink(quoted.platform, quoted.externalId) : null) ?? undefined)
    : undefined;

  const citation = () => {
    const author = post.author.name || t("library.citation.unknownAuthor");
    const handle = post.author.handle?.replace(/^@/, "").trim();
    const quotedText = post.text.replace(/\s+/g, " ").trim().slice(0, 90);
    const posted = post.postedAt != null
      ? formatDateTime(post.postedAt)
      : (post.postedLabel || t("library.citation.unknownTime"));
    const parts = [handle ? `${author} (@${handle})` : author];
    if (quotedText) parts.push(`"${quotedText}"`);
    parts.push(
      t("library.citation.posted", {
        platform: platformLabel(post.platform, post.context),
        posted,
        captured: formatDateTime(post.capturedAt),
      }),
    );
    return `${parts.join(" — ")} ${shareUrl ?? ""}`.trim();
  };

  const dismissMenu = () => {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  };

  const exportMarkdown = () => {
    dismissMenu();
    downloadText(
      exportFilename(`aftersee-${post.platform}`, "md"),
      archiveToMarkdown([post], t("library.export.singlePost")),
      "text/markdown",
    );
    onToast(t("library.toast.markdownExported"));
  };

  const postedText = post.postedAt != null
    ? formatDateTime(post.postedAt)
    : post.postedLabel || "—";

  // Everything that used to make a 20-row wall. The six everyday fields stay in
  // `.dw-meta`; the rest is one disclosure away. `detailRows.length` drives the
  // count on the disclosure button so it always matches what is actually there.
  const detailRows: ReactNode[] = [];
  if (post.subtype) {
    detailRows.push(
      <div key="subtype">
        <dt>{t("library.meta.subtype")}</dt>
        <dd>{post.subtype}</dd>
      </div>,
    );
  }
  if (post.durationSec != null) {
    detailRows.push(
      <div key="duration">
        <dt>{t("library.meta.duration")}</dt>
        <dd>{clockFromSeconds(post.durationSec)}</dd>
      </div>,
    );
  }
  if (post.edited) {
    detailRows.push(
      <div key="edited">
        <dt>{t("library.meta.edited")}</dt>
        <dd>{t("library.meta.yes")}</dd>
      </div>,
    );
  }
  if (post.author.followersLabel) {
    detailRows.push(
      <div key="followers">
        <dt>{t("library.meta.followers")}</dt>
        <dd>{post.author.followersLabel}</dd>
      </div>,
    );
  }
  if (post.author.verified) {
    detailRows.push(
      <div key="verified">
        <dt>{t("library.meta.verified")}</dt>
        <dd>{t("library.meta.yes")}</dd>
      </div>,
    );
  }
  if (post.topics?.length) {
    detailRows.push(
      <div key="topics">
        <dt>{t("library.meta.topics")}</dt>
        <dd>{post.topics.join(" · ")}</dd>
      </div>,
    );
  }
  if (post.source) {
    detailRows.push(
      <div key="source">
        <dt>{t("library.meta.source")}</dt>
        <dd>{post.source}</dd>
      </div>,
    );
  }
  if (post.audio) {
    detailRows.push(
      <div key="audio">
        <dt>{t("library.meta.audio")}</dt>
        <dd>{post.audio}</dd>
      </div>,
    );
  }
  if (post.coauthors?.length) {
    detailRows.push(
      <div key="coauthors">
        <dt>{t("library.meta.coauthors")}</dt>
        <dd>{post.coauthors.join(", ")}</dd>
      </div>,
    );
  }
  if (post.audience) {
    detailRows.push(
      <div key="audience">
        <dt>{t("library.meta.audience")}</dt>
        <dd>{post.audience}</dd>
      </div>,
    );
  }
  if (post.location) {
    detailRows.push(
      <div key="location">
        <dt>{t("library.meta.location")}</dt>
        <dd>{post.location}</dd>
      </div>,
    );
  }
  if (post.linkPreview) {
    detailRows.push(
      <div key="linkPreview">
        <dt>{t("library.meta.linkPreview")}</dt>
        <dd>
          {[post.linkPreview.title, post.linkPreview.siteName].filter(Boolean).join(" — ")}
          {post.linkPreview.description ? (
            <div className="muted small">{post.linkPreview.description}</div>
          ) : null}
        </dd>
      </div>,
    );
  }
  if (post.articleTitle) {
    detailRows.push(
      <div key="articleTitle">
        <dt>{t("library.meta.articleTitle")}</dt>
        <dd>{post.articleTitle}</dd>
      </div>,
    );
  }
  if (post.flair) {
    detailRows.push(
      <div key="flair">
        <dt>{t("library.meta.flair")}</dt>
        <dd>{post.flair}</dd>
      </div>,
    );
  }
  if (post.nsfw) {
    detailRows.push(
      <div key="nsfw">
        <dt>{t("library.meta.nsfw")}</dt>
        <dd>{t("library.meta.yes")}</dd>
      </div>,
    );
  }
  if (post.spoiler) {
    detailRows.push(
      <div key="spoiler">
        <dt>{t("library.meta.spoiler")}</dt>
        <dd>{t("library.meta.yes")}</dd>
      </div>,
    );
  }
  if (post.paywalled) {
    detailRows.push(
      <div key="paywalled">
        <dt>{t("library.meta.paywalled")}</dt>
        <dd>{t("library.meta.yes")}</dd>
      </div>,
    );
  }
  detailRows.push(
    <div key="seenIn">
      <dt>{t("library.meta.seenIn")}</dt>
      <dd>
        {post.context.sourceName ? `${post.context.sourceName} · ` : ""}
        {surfaceLabel(post.context.surface)}
      </dd>
    </div>,
  );
  detailRows.push(
    <div key="observed">
      <dt>{t("library.meta.observed")}</dt>
      <dd title={t("library.meta.sightingHint")}>
        {post.sightings === 1 ? t("library.timeOne") : t("library.times", { count: post.sightings })}
        {post.lastSeenAt !== post.capturedAt ? t("library.meta.lastSeen", { ago: ago(post.lastSeenAt) }) : ""}
        {post.viewMs > 0 ? t("library.meta.read", { duration: formatDuration(post.viewMs) }) : ""}
      </dd>
    </div>,
  );
  if (post.adSignals.length > 0) {
    detailRows.push(
      <div key="adSignals">
        <dt>{t("library.meta.adSignals")}</dt>
        <dd className="muted small">{post.adSignals.join(" · ")}</dd>
      </div>,
    );
  }
  if (outboundUrl) {
    detailRows.push(
      <div key="linksTo">
        <dt>{t("library.meta.linksTo")}</dt>
        <dd className="meta-url" title={outboundUrl}>
          <a href={outboundUrl} target="_blank" rel="noreferrer">
            {outboundLabel(outboundUrl)}
          </a>
          <span className="muted small">{t("library.meta.outboundNote")}</span>
        </dd>
      </div>,
    );
  }
  const extraCount = detailRows.length;

  return (
    <div
      className={`drawer-backdrop dw-backdrop${docked ? " is-docked" : ""}`}
      onClick={docked ? undefined : onClose}
    >
      <aside
        className="drawer dw-drawer"
        ref={drawerRef}
        role={docked ? "region" : "dialog"}
        aria-modal={docked ? undefined : true}
        aria-label={t("library.drawer.aria", { author: post.author.name })}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="drawer-head dw-head">
          <div className="dw-idrow">
            {avatarUrl ? (
              <img
                className="avatar dw-avatar"
                src={avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setAvatarBroken(true)}
              />
            ) : (
              <div className="avatar avatar--fallback dw-avatar" aria-hidden="true">
                {authorInitials(post.author.name)}
              </div>
            )}
            <div className="dw-idtext">
              <div className="dw-nameline">
                {authorUrl ? (
                  <a
                    className="drawer-author-name dw-author-name"
                    href={authorUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {post.author.name}
                  </a>
                ) : (
                  <span className="drawer-author-name dw-author-name">{post.author.name}</span>
                )}
                {post.author.handle ? (
                  <span className="dw-handle">@{post.author.handle.replace(/^@/, "")}</span>
                ) : null}
              </div>
              <div className="dw-idsub">
                <PlatformChip platform={post.platform} context={post.context} />
                <span className="dw-sepdot" aria-hidden="true">
                  ·
                </span>
                <span className="dw-savedago">
                  {t("library.drawer.saved", { ago: ago(post.capturedAt) })}
                </span>
              </div>
            </div>
            <div className="dw-nav" role="group" aria-label={t("library.drawer.navAria")}>
              <button
                type="button"
                className="icon-btn dw-navbtn"
                onClick={onPrevious}
                disabled={!onPrevious}
                aria-label={t("library.drawer.previous")}
                title={t("library.drawer.previous")}
              >
                <ArrowUpIcon />
              </button>
              {position && position.total > 0 ? (
                <span className="dw-navpos">
                  {t("library.drawer.position", {
                    index: position.index + 1,
                    total: position.total,
                  })}
                </span>
              ) : null}
              <button
                type="button"
                className="icon-btn dw-navbtn"
                onClick={onNext}
                disabled={!onNext}
                aria-label={t("library.drawer.next")}
                title={t("library.drawer.next")}
              >
                <ArrowDownIcon />
              </button>
            </div>
            <button
              type="button"
              className="icon-btn dw-close"
              ref={closeRef}
              onClick={onClose}
              aria-label={t("library.drawer.close")}
              title={t("library.drawer.close")}
            >
              <CloseIcon />
            </button>
          </div>
          <div className="dw-chips">
            <span className="badge dw-chip">{kindLabel(post.kind)}</span>
            {post.saved ? (
              <span className="badge badge-saved dw-chip dw-chip--saved">
                <BookmarkFilledIcon /> {t("library.badge.saved")}
              </span>
            ) : null}
            {post.isAd ? (
              <span className="badge badge-ad dw-chip" title={post.adSignals.join(", ")}>
                {t("library.badge.ad")}
              </span>
            ) : null}
            {post.isForum ? (
              <span className="badge badge-forum dw-chip">
                {post.platform === "reddit" ? t("library.badge.forum") : t("library.badge.group")}
              </span>
            ) : null}
            {post.author.verified ? (
              <span className="badge dw-chip dw-chip--verified">{t("library.meta.verified")}</span>
            ) : null}
            <span className="dw-chipslot" data-de-slot="toolbar" />
          </div>
        </header>

        <div className="drawer-scroll dw-body" ref={drawerScrollRef}>
          {post.replyToPost ? <ReplyParentCard reference={post.replyToPost} /> : null}
          {post.text ? <p className="drawer-text">{post.text}</p> : null}
          {post.description ? (
            <section className="drawer-description">
              <p className="muted small">{t("library.meta.description")}</p>
              <p className="drawer-text">{post.description}</p>
            </section>
          ) : null}
          {post.translatedFrom ? (
            <p className="muted small drawer-translated">
              {t("library.meta.translatedFrom")} · {post.translatedFrom}
            </p>
          ) : null}
          {post.sourceText ? (
            <section className="drawer-description drawer-source-text">
              <p className="muted small">{t("library.meta.originalText")}</p>
              <p className="drawer-text">{post.sourceText}</p>
            </section>
          ) : null}

          {media.length > 0 ? (
            <div className={`media-grid media-grid--${Math.min(media.length, 4)}`}>
              {media.map((item, index) => {
                const key = `${item.url}-${index}`;
                const snapshotSrc = snapshotMedia[key];
                const src = snapshotSrc ?? safeImageSrc(item.url);
                const failed = Boolean(brokenMedia[key]) || !src;
                const ratio = mediaAspectRatio(item.width, item.height) ?? mediaRatios[key] ?? null;
                const showsPlay =
                  !failed &&
                  (item.kind === "video" ||
                    item.kind === "poster" ||
                    (index === 0 && (post.kind === "reel" || post.kind === "video")));
                return (
                  <a
                    className={`media-tile${failed ? " media-tile--unavailable" : ""}`}
                    key={key}
                    href={postUrl ?? safeHttpUrl(item.url) ?? "#"}
                    target="_blank"
                    rel="noreferrer"
                    title={t("library.media.remoteTitle")}
                    style={ratio ? { aspectRatio: `${ratio}` } : undefined}
                  >
                    {failed ? (
                      <MediaUnavailable compact={media.length > 1} note={t("library.media.failedNote")} />
                    ) : (
                      <img
                        src={src}
                        alt={item.alt ?? ""}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onLoad={(event) => {
                          const loaded = mediaAspectRatio(
                            event.currentTarget.naturalWidth,
                            event.currentTarget.naturalHeight,
                          );
                          if (loaded == null) return;
                          setMediaRatios((current) =>
                            current[key] === loaded ? current : { ...current, [key]: loaded },
                          );
                        }}
                        onError={() => {
                          if (!snapshotSrc && item.snapshot) {
                            loadSnapshotSource(item.snapshot, key, false);
                            return;
                          }
                          setBrokenMedia((current) => ({ ...current, [key]: true }));
                        }}
                      />
                    )}
                    {showsPlay ? <span className="card-play" aria-hidden="true" /> : null}
                  </a>
                );
              })}
            </div>
          ) : null}
          {quoted ? (
            <section className="quoted-card" aria-label={t("library.quoted.aria")}>
              <div className="quoted-head">
                <span className="quoted-label">{t("library.quoted.label")}</span>
                <PlatformChip platform={quoted.platform} compact withLabel={false} />
                {quoted.unavailable ? <span className="quoted-flag">{t("library.quoted.unavailable")}</span> : null}
              </div>

              {quoted.unavailable ? (
                <p className="quoted-unavailable">{t("library.quoted.deleted")}</p>
              ) : (
                <>
                  <div className="quoted-author">
                    {quotedAvatarUrl ? (
                      <img
                        className="quoted-avatar"
                        src={quotedAvatarUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => setQuotedAvatarBroken(true)}
                      />
                    ) : (
                      <span className="quoted-avatar quoted-avatar--fallback" aria-hidden="true">
                        {authorInitials(quoted.author.name)}
                      </span>
                    )}
                    <div className="quoted-identity">
                      <span className="quoted-name">{quoted.author.name || t("library.quoted.unknownAuthor")}</span>
                      {quotedHandle ? <span className="quoted-handle">@{quotedHandle}</span> : null}
                      {quotedDate ? (
                        <time className="quoted-date" dateTime={quotedDateTime}>
                          {quotedDate}
                        </time>
                      ) : null}
                    </div>
                  </div>

                  {quotedText ? (
                    <p
                      className={`quoted-text${quotedExpanded ? " is-expanded" : ""}`}
                      id={quotedCanExpand ? `quoted-text-${post.id}` : undefined}
                    >
                      {quotedText}
                    </p>
                  ) : (
                    <p className="quoted-text quoted-text--muted">{t("library.quoted.noCaption")}</p>
                  )}
                  {quotedCanExpand ? (
                    <button
                      type="button"
                      className="link-btn quoted-expand"
                      aria-expanded={quotedExpanded}
                      aria-controls={`quoted-text-${post.id}`}
                      onClick={() => setQuotedExpanded((value) => !value)}
                    >
                      {quotedExpanded ? t("library.quoted.showLess") : t("library.quoted.showMore")}
                    </button>
                  ) : null}

                  {quotedMedia.length > 0 ? (
                    <div className={`quoted-media quoted-media--${quotedMedia.length}`}>
                      {quotedMedia.map((item, index) => {
                        const key = `${item.url}-${index}`;
                        const snapshotSrc = quotedSnapshotMedia[key];
                        const src = snapshotSrc ?? safeImageSrc(item.url);
                        const failed = Boolean(quotedMediaBroken[key]) || !src;
                        const href = quotedOpenUrl ?? safeHttpUrl(item.url);
                        const ratio =
                          mediaAspectRatio(item.width, item.height) ?? quotedMediaRatios[key] ?? null;
                        const showsPlay = !failed && (item.kind === "video" || item.kind === "poster");
                        const tileStyle = ratio ? { aspectRatio: `${ratio}` } : undefined;
                        const image = (
                          failed ? (
                            <MediaUnavailable compact note={t("library.media.failedNote")} />
                          ) : (
                            <img
                              src={src}
                              alt={item.alt ?? ""}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              onLoad={(event) => {
                                const loaded = mediaAspectRatio(
                                  event.currentTarget.naturalWidth,
                                  event.currentTarget.naturalHeight,
                                );
                                if (loaded == null) return;
                                setQuotedMediaRatios((current) =>
                                  current[key] === loaded ? current : { ...current, [key]: loaded },
                                );
                              }}
                              onError={() => {
                                if (!snapshotSrc && item.snapshot) {
                                  loadSnapshotSource(item.snapshot, key, true);
                                  return;
                                }
                                setQuotedMediaBroken((current) => ({ ...current, [key]: true }));
                              }}
                            />
                          )
                        );
                        return href ? (
                          <a
                            className={`quoted-media-tile${failed ? " media-tile--unavailable" : ""}`}
                            key={key}
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            title={t("library.media.remoteTitle")}
                            style={tileStyle}
                          >
                            {image}
                            {showsPlay ? <span className="card-play" aria-hidden="true" /> : null}
                          </a>
                        ) : (
                          <span
                            className={`quoted-media-tile${failed ? " media-tile--unavailable" : ""}`}
                            key={key}
                            style={tileStyle}
                          >
                            {image}
                            {showsPlay ? <span className="card-play" aria-hidden="true" /> : null}
                          </span>
                        );
                      })}
                    </div>
                  ) : null}

                  {quotedOpenUrl ? (
                    <a className="link-btn quoted-open" href={quotedOpenUrl} target="_blank" rel="noreferrer">
                      {t("library.quoted.open")} <span aria-hidden="true">↗</span>
                    </a>
                  ) : null}

                  {quoted.innerDepth === 2 ? (
                    <p className="quoted-inner">
                      {t("library.quoted.inner")}
                    </p>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          {stats.length > 0 ? (
            <dl className="drawer-stats dw-stats" aria-label={t("library.stats.aria")}>
              {stats.map((entry, index) => (
                <div key={entry.key}>
                  <dt>{entry.label}</dt>
                  <dd title={`${formatStatFull(entry.value)} ${entry.label}${entry.detail ? ` · ${entry.detail}` : ""}`}>
                    {formatStatValue(entry.value)}
                    {entry.detail ? (
                      <span className="stat-breakdown">
                        <span aria-hidden="true">· </span>
                        {entry.detail}
                      </span>
                    ) : null}
                  </dd>
                  {index < stats.length - 1 ? (
                    <span className="dw-statsep" aria-hidden="true">
                      ·
                    </span>
                  ) : null}
                </div>
              ))}
            </dl>
          ) : null}

          {post.pollOptions?.length ? (
            <section className="poll-options">
              <h3>{t("library.meta.pollOptions")}</h3>
              <ol>
                {post.pollOptions.map((option, index) => (
                  <li key={index}>
                    {option.text}
                    {option.points != null ? (
                      <span className="muted">
                        {" "}
                        · {t("library.meta.pollPoints", { count: option.points })}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          <dl className="dw-meta">
            <div>
              <dt>{t("library.meta.platform")}</dt>
              <dd>{platformLabel(post.platform, post.context)}</dd>
            </div>
            <div>
              <dt>{t("library.meta.posted")}</dt>
              <dd className="dw-meta-dd" data-de-slot="posted">
                <span className="dw-fallback">{postedText}</span>
              </dd>
            </div>
            <div>
              <dt>{t("library.meta.captured")}</dt>
              <dd>{formatDateTime(post.capturedAt)}</dd>
            </div>
            <div>
              <dt>{t("library.meta.permalink")}</dt>
              <dd className="dw-meta-link meta-url" title={postUrl ?? undefined}>
                {postUrl ? (
                  <a href={postUrl} target="_blank" rel="noreferrer">
                    {outboundLabel(postUrl)}
                  </a>
                ) : (
                  t("library.meta.noPermalink")
                )}
              </dd>
            </div>
            {post.lang ? (
              <div>
                <dt>{t("library.meta.language")}</dt>
                <dd>{post.lang}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t("library.extras.collections")}</dt>
              <dd className="dw-meta-dd" data-de-slot="collections">
                <span className="dw-fallback">—</span>
              </dd>
            </div>
          </dl>

          <button
            type="button"
            className="link-btn dw-more"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen((value) => !value)}
          >
            <ChevronDownIcon className={`dw-more-icon${detailsOpen ? " is-open" : ""}`} />
            <span>{t("library.drawer.moreDetails", { count: extraCount })}</span>
          </button>

          <div className="dw-details" id={detailsId} hidden={!detailsOpen}>
            {quality.level !== "full" && quality.notes.length > 0 ? (
              <p className={`drawer-quality is-${quality.level}`}>
                <strong>
                  {quality.level === "sparse"
                    ? t("library.quality.sparseTitle")
                    : t("library.quality.partialTitle")}
                </strong>{" "}
                {quality.notes.join(" ")}
              </p>
            ) : null}
            <dl className="meta-list dw-detail-list">{detailRows}</dl>
          </div>

          {showQuotedBy ? (
            <button
              type="button"
              className="btn btn-sm quoted-by"
              onClick={() => onShowQuotedBy?.(post.id)}
              aria-label={
                quotedByTotal === 1
                  ? t("library.quotedBy.ariaOne")
                  : t("library.quotedBy.ariaMany", { count: formatStatValue(quotedByTotal) })
              }
            >
              <span className="quoted-by-mark" aria-hidden="true">
                “
              </span>
              {quotedByTotal === 1
                ? t("library.quotedBy.one")
                : t("library.quotedBy.many", { count: formatStatValue(quotedByTotal) })}
            </button>
          ) : null}

          <div
            ref={tagEditorRef}
            className="tag-editor dw-tags"
            role="group"
            aria-label={t("library.section.tags")}
            onBlur={(event) => {
              const next = event.relatedTarget as Node | null;
              if (next && tagEditorRef.current?.contains(next)) return;
              setTagFocused(false);
              setTagActiveIndex(-1);
              addTag();
            }}
          >
            <div className="tag-editor-list dw-taglist">
              {tags.map((tag) => (
                <span className="tag tag--removable dw-tag" key={tag}>
                  {tag}
                  <button
                    type="button"
                    onClick={() => removeTag(tag)}
                    aria-label={t("library.tag.removeAria", { tag })}
                    title={t("library.tag.removeAria", { tag })}
                  >
                    <CloseIcon />
                  </button>
                </span>
              ))}
              <input
                className="tag-input dw-tag-input"
                value={tagDraft}
                placeholder={t("library.drawer.addTag")}
                role="combobox"
                aria-expanded={tagSuggestionsOpen}
                aria-controls={tagSuggestionsOpen ? tagListId : undefined}
                aria-autocomplete="list"
                aria-activedescendant={activeTagIndex >= 0 ? `${tagListId}-${activeTagIndex}` : undefined}
                autoComplete="off"
                onChange={(event) => {
                  setTagDraft(event.target.value);
                  setTagActiveIndex(-1);
                }}
                onFocus={() => setTagFocused(true)}
                onKeyDown={(event) => {
                  if (tagSuggestionsOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                    event.preventDefault();
                    setTagActiveIndex((current) => {
                      const count = tagChoices.length;
                      if (count === 0) return -1;
                      if (current < 0 || current >= count) {
                        return event.key === "ArrowDown" ? 0 : count - 1;
                      }
                      return event.key === "ArrowDown"
                        ? (current + 1) % count
                        : (current - 1 + count) % count;
                    });
                    return;
                  }
                  if (event.key === "Enter" || event.key === ",") {
                    event.preventDefault();
                    const chosen = activeTagIndex >= 0 ? tagChoices[activeTagIndex] : undefined;
                    addTag(chosen?.tag ?? tagDraft);
                  }
                }}
                aria-label={t("library.tag.addAria")}
              />
            </div>
            {tagSuggestionsOpen ? (
              <div
                className="tag-suggestions dw-tag-suggestions"
                id={tagListId}
                role="listbox"
                aria-label={t("library.tag.suggestions")}
              >
                {tagChoices.map((choice, index) => {
                  const active = index === activeTagIndex;
                  return (
                    <button
                      key={choice.create ? `create:${choice.tag}` : `tag:${choice.tag}`}
                      id={`${tagListId}-${index}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      tabIndex={-1}
                      className={`tag-suggestion${active ? " is-active" : ""}${choice.create ? " tag-suggestion--create" : ""}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setTagActiveIndex(index)}
                      onClick={() => addTag(choice.tag)}
                    >
                      {choice.create
                        ? t("library.tag.create", { tag: `#${choice.tag}` })
                        : `#${choice.tag}`}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>

        <footer className="drawer-foot dw-foot">
          <div className="drawer-actions dw-actions">
            {onNext ? (
              <button
                type="button"
                className="btn btn-primary dw-btn dw-nextbtn"
                onClick={onNext}
                aria-label={t("library.drawer.next")}
              >
                <span>{t("library.drawer.next")}</span> <ArrowRightIcon aria-hidden="true" />
              </button>
            ) : null}
            {postUrl ? (
              <a
                className="btn btn-primary dw-btn dw-btn--primary"
                href={postUrl}
                target="_blank"
                rel="noreferrer"
                aria-label={t("library.drawer.openOriginalAria", { author: post.author.name })}
              >
                <ExternalIcon /> <span>{t("library.drawer.openOriginal")}</span>
                <span aria-hidden="true">↗</span>
              </a>
            ) : null}
            <button
              type="button"
              className={`btn dw-btn dw-savetoggle${post.saved ? " is-saved" : ""}`}
              onClick={() => onToggleSave(post)}
              aria-pressed={post.saved}
              aria-label={post.saved ? t("library.drawer.unsaveAria") : t("library.drawer.saveAria")}
            >
              {post.saved ? <BookmarkFilledIcon /> : <BookmarkIcon />}
              <span>{t("library.common.save")}</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost dw-btn dw-footbtn"
              onClick={() => void copy(shareUrl ?? "", t("library.copy.link"))}
              disabled={!shareUrl}
              aria-label={t("library.copy.linkAria")}
            >
              <LinkIcon />
              <span>{t("library.drawer.copyLink")}</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost dw-btn dw-footbtn"
              onClick={() => void sharePost()}
              disabled={!(shareUrl ?? postUrl)}
            >
              <ShareIcon />
              <span>{t("library.drawer.share")}</span>
            </button>
            <div className="dw-menuanchor">
              <button
                type="button"
                className="btn btn-ghost dw-btn dw-morebtn"
                ref={menuButtonRef}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls={menuId}
                onClick={() => setMenuOpen((value) => !value)}
              >
                {t("library.drawer.more")}
              </button>
              {menuOpen ? (
                <div
                  className="dw-menu ui-dropdown-menu ui-dropdown-menu--up"
                  id={menuId}
                  role="menu"
                  aria-label={t("library.drawer.moreActions")}
                  ref={menuRef}
                  onKeyDown={(event) => {
                    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                    const items = Array.from(
                      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [],
                    );
                    if (items.length === 0) return;
                    event.preventDefault();
                    const current = items.indexOf(document.activeElement as HTMLElement);
                    let next = current;
                    if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
                    if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
                    if (event.key === "Home") next = 0;
                    if (event.key === "End") next = items.length - 1;
                    items[next]?.focus();
                  }}
                >
                  {onFilterAuthor ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="ui-dropdown-item"
                      onClick={() => {
                        setMenuOpen(false);
                        onFilterAuthor(post);
                        onClose();
                      }}
                    >
                      {t("library.drawer.moreByAuthor")}
                    </button>
                  ) : null}
                  {authorUrl ? (
                    <a
                      role="menuitem"
                      className="ui-dropdown-item"
                      href={authorUrl}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setMenuOpen(false)}
                    >
                      {t("library.drawer.profile")}
                    </a>
                  ) : null}
                  {onFilterAuthor || authorUrl ? <hr className="ui-dropdown-divider" /> : null}
                  <button
                    type="button"
                    role="menuitem"
                    className="ui-dropdown-item"
                    disabled={!post.text}
                    onClick={() => {
                      dismissMenu();
                      void copy(post.text, t("library.copy.text"));
                    }}
                  >
                    {t("library.drawer.copyText")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ui-dropdown-item"
                    onClick={() => {
                      dismissMenu();
                      void copy(citation(), t("library.copy.citation"));
                    }}
                  >
                    {t("library.drawer.copyCitation")}
                  </button>
                  <button type="button" role="menuitem" className="ui-dropdown-item" onClick={exportMarkdown}>
                    {t("library.drawer.exportMarkdown")}
                  </button>
                  <hr className="ui-dropdown-divider" />
                  {/* Deletion is undoable for a few seconds, so there is no
                      "are you sure?" second click; the toast Undo is the net. */}
                  <button
                    type="button"
                    role="menuitem"
                    className="ui-dropdown-item ui-dropdown-danger dw-danger"
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete(post);
                    }}
                  >
                    {t("library.common.delete")}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </footer>
      </aside>
    </div>
  );
}
