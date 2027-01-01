import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authorInitials } from "@/lib/author";
import { mediaForDisplay } from "@/lib/media";
import { dayLabel, formatCount, formatDuration } from "@/lib/time";
import type { CapturedPost, QuotedRef } from "@/lib/types";
import { useLocale, type LocaleContext, type MessageKey } from "@/lib/i18n";
import { platformLabel } from "@/lib/platforms";
import { PlatformChip } from "@/lib/ui/PlatformChip";
import {
  BookmarkFilledIcon,
  BookmarkIcon,
  ChevronDownIcon,
  CloseIcon,
  ExternalIcon,
  HelpIcon,
  PauseIcon,
  PlayIcon,
} from "@/lib/ui/icons";
import { useAgo } from "@/lib/ui/hooks";
import { safeImageSrc } from "@/lib/url";
import { formatStatFull, formatStatValue, statEntries } from "./PostDrawer";
import { dayLabelText, kindLabel, postCountLabel } from "./helpers";
import { MediaUnavailable } from "./MediaFallback";
import "./replay-templates.css";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Reading pace for auto-scroll, in CSS pixels per second. */
const PACE = 78;

/** Line below the sticky day header where the current card is considered to start. */
const CARD_ANCHOR = 64;

/** Wait this long after the last scroll event before trusting raw geometry over a jump target. */
const SETTLE_MS = 260;

/** Upper bound for keeping a jump destination on screen while a smooth scroll is in flight. */
const JUMP_SETTLE_MS = 1_500;

export interface ReplayCardRect {
  top: number;
  bottom: number;
}

/**
 * Which saved post should the replay counter show for a scroll position?
 *
 * `rects` are card boxes relative to the scroll viewport. The current card is
 * the last one whose top has crossed the anchor line just below the sticky day
 * header (the card's 56px scroll margin lets a jumped-to card land there). At
 * the very top the first card wins; at the very bottom the last card wins even
 * when the final cards are too short to reach the anchor. Pure so the
 * scroll-position maths can be evaluated without a layout engine.
 */
export function replayIndexAt(
  rects: ReadonlyArray<ReplayCardRect>,
  viewportTop: number,
  options: { atTop?: boolean; atBottom?: boolean } = {},
): number {
  if (rects.length === 0) return 0;
  if (options.atTop) return 0;
  if (options.atBottom) return rects.length - 1;
  const probe = viewportTop + CARD_ANCHOR;
  let current = 0;
  for (let position = 0; position < rects.length; position += 1) {
    if (rects[position].top <= probe) current = position;
  }
  return current;
}

type FeedGroup = { key: string; label: string; posts: CapturedPost[]; gap: string | null };

/**
 * How long the archive skipped between two saved posts. Real feeds never say
 * this, but a replay is a story about a day — a bare "next post" would read as
 * if the two were adjacent in time.
 */
function gapLabel(ms: number, earlier: boolean, t: LocaleContext["t"]): string | null {
  // Sub-day gaps are noise in a line that already carries a date and a count.
  if (ms < 36 * HOUR) return null;
  const days = Math.round(ms / DAY);
  if (days < 30) {
    if (days === 1) return t(earlier ? "library.replay.gapDayOneEarlier" : "library.replay.gapDayOne");
    return t(earlier ? "library.replay.gapDaysEarlier" : "library.replay.gapDays", { count: days });
  }
  const months = Math.round(days / 30);
  if (months < 18) {
    if (months === 1) {
      return t(earlier ? "library.replay.gapMonthOneEarlier" : "library.replay.gapMonthOne");
    }
    return t(earlier ? "library.replay.gapMonthsEarlier" : "library.replay.gapMonths", { count: months });
  }
  const years = Math.max(2, Math.round(days / 365));
  return t(earlier ? "library.replay.gapYearsEarlier" : "library.replay.gapYears", { count: years });
}

function groupByDay(posts: CapturedPost[], t: LocaleContext["t"]): FeedGroup[] {
  const groups: FeedGroup[] = [];
  for (const post of posts) {
    const key = new Date(post.capturedAt).toDateString();
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.posts.push(post);
      continue;
    }
    const previous = last?.posts[last.posts.length - 1];
    const earlier = previous ? post.capturedAt < previous.capturedAt : false;
    groups.push({
      key,
      label: dayLabelText(dayLabel(post.capturedAt)),
      posts: [post],
      gap: previous ? gapLabel(Math.abs(post.capturedAt - previous.capturedAt), earlier, t) : null,
    });
  }
  return groups;
}

function groupIndexAt(groups: FeedGroup[], position: number): number {
  let seen = 0;
  for (let group = 0; group < groups.length; group += 1) {
    seen += groups[group].posts.length;
    if (position < seen) return group;
  }
  return groups.length - 1;
}

type ReplayHelpRow = { keys: string[]; labelKey: MessageKey };

const REPLAY_HELP_ROWS: ReadonlyArray<ReplayHelpRow> = [
  { keys: ["j"], labelKey: "library.shortcuts.replayNext" },
  { keys: ["k"], labelKey: "library.shortcuts.replayPrev" },
  { keys: ["Space"], labelKey: "library.shortcuts.replayAutoScroll" },
  { keys: ["O"], labelKey: "library.shortcuts.replayOpenOriginal" },
  { keys: ["Home"], labelKey: "library.replay.shortcutFirst" },
  { keys: ["End"], labelKey: "library.replay.shortcutLast" },
  { keys: ["["], labelKey: "library.replay.shortcutDayPrev" },
  { keys: ["]"], labelKey: "library.replay.shortcutDayNext" },
  { keys: ["Esc"], labelKey: "library.shortcuts.replayExit" },
];

/**
 * Replay is a feed, not a slideshow: one continuous scroll over the current
 * result set, day dividers, the gaps time left between posts, and an optional
 * auto-scroll that moves at reading pace. Everything is already in the
 * archive; "Open original" leaves for the live post.
 */
export default function Replay({
  posts,
  start = 0,
  startId = null,
  order = "newest",
  onClose,
  onToggleSave,
}: {
  posts: CapturedPost[];
  start?: number;
  /** Land on this post when the replay opens (the library's keyboard focus). */
  startId?: string | null;
  /** Which end to start from. The library's "oldest first" sort flips the replay too. */
  order?: "newest" | "oldest";
  onClose: () => void;
  onToggleSave?: (post: CapturedPost) => void;
}) {
  const { t } = useLocale();
  const scroller = useRef<HTMLDivElement>(null);
  const cards = useRef<Array<HTMLElement | null>>([]);
  const closeRef = useRef<HTMLButtonElement>(null);
  const frame = useRef(0);
  const settle = useRef(0);
  const settleDeadline = useRef(0);
  const targetRef = useRef<number | null>(null);
  // A replay reads the archive in time order, but its direction follows the
  // library: the default "recent" sort means newest first. Non-chronological
  // sorts (relevance, author) have no meaningful time direction, so they open
  // at the newest end rather than the oldest.
  const ordered = useMemo(
    () =>
      order === "oldest"
        ? [...posts].sort((a, b) => a.capturedAt - b.capturedAt)
        : [...posts].sort((a, b) => b.capturedAt - a.capturedAt),
    [posts, order],
  );
  const initialIndex = useMemo(() => {
    const fallback = Math.max(0, Math.min(ordered.length - 1, start));
    if (!startId) return fallback;
    const found = ordered.findIndex((post) => post.id === startId);
    return found >= 0 ? found : fallback;
  }, [ordered, start, startId]);
  const indexRef = useRef(initialIndex);
  const orderedRef = useRef(ordered);
  orderedRef.current = ordered;
  const countRef = useRef(ordered.length);
  countRef.current = ordered.length;
  const groups = useMemo(() => groupByDay(ordered, t), [ordered, t]);
  const positions = useMemo(() => new Map(ordered.map((post, position) => [post.id, position])), [ordered]);
  const [index, setIndex] = useState(initialIndex);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpOpenRef = useRef(false);
  helpOpenRef.current = helpOpen;
  const helpButtonRef = useRef<HTMLButtonElement>(null);
  const helpWrapRef = useRef<HTMLDivElement>(null);
  const helpCloseRef = useRef<HTMLButtonElement>(null);
  const [dayMenuOpen, setDayMenuOpen] = useState(false);
  const dayMenuOpenRef = useRef(false);
  dayMenuOpenRef.current = dayMenuOpen;
  const dayMenuWrapRef = useRef<HTMLDivElement>(null);
  const dayButtonRef = useRef<HTMLButtonElement>(null);
  const groupStarts = useMemo(() => {
    let position = 0;
    return groups.map((group) => {
      const startAt = position;
      position += group.posts.length;
      return startAt;
    });
  }, [groups]);
  const currentGroup = useMemo(() => groupIndexAt(groups, index), [groups, index]);
  const currentDayLabel = currentGroup >= 0 ? groups[currentGroup]?.label ?? "" : "";

  const measure = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const count = countRef.current;
    const max = element.scrollHeight - element.clientHeight;
    setProgress(max > 0 ? Math.min(1, Math.max(0, element.scrollTop / max)) : 0);
    if (count === 0) return;
    const origin = element.getBoundingClientRect().top;
    const rects: ReplayCardRect[] = [];
    for (let position = 0; position < count; position += 1) {
      const node = cards.current[position];
      if (!node) {
        rects.push({ top: Number.POSITIVE_INFINITY, bottom: Number.POSITIVE_INFINITY });
        continue;
      }
      const rect = node.getBoundingClientRect();
      rects.push({ top: rect.top - origin, bottom: rect.bottom - origin });
    }
    const atTop = element.scrollTop <= 1;
    const atBottom = max > 0 ? element.scrollTop >= max - 2 : true;
    const measured = replayIndexAt(rects, 0, { atTop, atBottom });
    const target = targetRef.current;
    if (target !== null) {
      // While a smooth jump is in flight, keep the counter on its destination;
      // only arrival (or the settle timer) may reconcile it with geometry.
      if (measured !== target && !(atBottom && target >= count - 1) && !(atTop && target === 0)) return;
      targetRef.current = null;
    }
    indexRef.current = measured;
    setIndex(measured);
  }, []);

  const armSettle = useCallback(() => {
    const tick = () => {
      settle.current = 0;
      if (targetRef.current === null) return;
      measure();
      if (targetRef.current !== null) {
        // A long smooth jump can outlive one timer tick (scroll events normally
        // reset it, but some platforms coalesce them). Keep the counter on the
        // destination until it arrives or the safety deadline passes.
        if (performance.now() < settleDeadline.current) {
          schedule(SETTLE_MS);
          return;
        }
        targetRef.current = null;
        measure();
      }
    };
    const schedule = (delay: number) => {
      if (settle.current) window.clearTimeout(settle.current);
      settle.current = window.setTimeout(tick, delay);
    };
    schedule(SETTLE_MS);
  }, [measure]);

  const onScroll = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      measure();
      if (targetRef.current !== null) armSettle();
    });
  }, [measure, armSettle]);

  const cancelJump = useCallback(() => {
    if (settle.current) {
      window.clearTimeout(settle.current);
      settle.current = 0;
    }
    if (targetRef.current !== null) {
      targetRef.current = null;
      measure();
    }
  }, [measure]);

  const stopAuto = useCallback(() => {
    setPlaying(false);
    cancelJump();
  }, [cancelJump]);

  const toggleAuto = useCallback(() => {
    if (playing) {
      setPlaying(false);
      return;
    }
    // Starting auto-scroll mid-jump: drop the pending destination so the
    // counter follows the cards actually passing the anchor, not the stale
    // jump target kept alive by the settle timer.
    cancelJump();
    setPlaying(true);
  }, [playing, cancelJump]);

  const closeHelp = useCallback((restoreFocus = false) => {
    setHelpOpen(false);
    if (restoreFocus) helpButtonRef.current?.focus();
  }, []);

  const openHelp = useCallback(() => {
    setPlaying(false);
    setDayMenuOpen(false);
    setHelpOpen(true);
  }, []);

  const jumpTo = useCallback((position: number) => {
    const count = countRef.current;
    if (count === 0) return;
    const clamped = Math.max(0, Math.min(count - 1, position));
    const node = cards.current[clamped];
    if (!node) return;
    // Show the destination at once instead of whatever card flashes past the
    // anchor mid-scroll; `measure`/the settle timer reconcile on arrival.
    targetRef.current = clamped;
    indexRef.current = clamped;
    setIndex(clamped);
    settleDeadline.current = performance.now() + JUMP_SETTLE_MS;
    node.scrollIntoView({ behavior: "smooth", block: "start" });
    armSettle();
  }, [armSettle]);

  const closeDayMenu = useCallback((restoreFocus = false) => {
    setDayMenuOpen(false);
    if (restoreFocus) dayButtonRef.current?.focus({ preventScroll: true });
  }, []);

  const jumpToDay = useCallback(
    (groupIndex: number) => {
      const target = Math.max(0, Math.min(groups.length - 1, groupIndex));
      setPlaying(false);
      jumpTo(groupStarts[target]);
    },
    [groups.length, groupStarts, jumpTo],
  );

  // One stable ref callback per position lets the memoised cards skip the
  // re-render that every scroll frame (index + progress) would otherwise cause.
  const registerCard = useCallback((position: number, node: HTMLElement | null) => {
    cards.current[position] = node;
  }, []);

  // Land on the requested post, lock the page behind, restore on close.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const count = countRef.current;
    const initial = Math.max(0, Math.min(count - 1, indexRef.current));
    targetRef.current = null;
    indexRef.current = initial;
    setIndex(initial);
    cards.current[initial]?.scrollIntoView({ block: "start" });
    measure();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previous;
      if (frame.current) cancelAnimationFrame(frame.current);
      if (settle.current) window.clearTimeout(settle.current);
      settle.current = 0;
      targetRef.current = null;
    };
  }, [measure]);

  // The day picker is a popover like the shortcut sheet: click outside
  // closes it, and focus starts on the current day so Tab can walk the list.
  useEffect(() => {
    if (!dayMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && dayMenuWrapRef.current?.contains(target)) return;
      setDayMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [dayMenuOpen]);

  useEffect(() => {
    if (!dayMenuOpen) return;
    const wrap = dayMenuWrapRef.current;
    const option =
      wrap?.querySelector<HTMLButtonElement>(".replay-day-option[aria-current='true']") ??
      wrap?.querySelector<HTMLButtonElement>(".replay-day-option");
    option?.focus({ preventScroll: true });
  }, [dayMenuOpen]);

  // The `?` sheet is a popover: entering it takes focus, leaving closes it.
  useEffect(() => {
    if (!helpOpen) return;
    helpCloseRef.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && helpWrapRef.current?.contains(target)) return;
      setHelpOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [helpOpen]);

  // Auto-scroll: a steady reading pace that stops at the end or on any input.
  useEffect(() => {
    if (!playing) return;
    let request = 0;
    let last = performance.now();
    const step = (now: number) => {
      const element = scroller.current;
      if (!element) return;
      const delta = Math.min(64, now - last);
      last = now;
      if (element.scrollTop + element.clientHeight >= element.scrollHeight - 2) {
        setPlaying(false);
        return;
      }
      element.scrollTop += (delta / 1000) * PACE;
      request = requestAnimationFrame(step);
    };
    request = requestAnimationFrame(step);
    return () => cancelAnimationFrame(request);
  }, [playing]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (helpOpenRef.current) {
        // The sheet owns the keyboard until dismissed. "?" toggles it shut;
        // scroll shortcuts wait until it closes.
        if (event.key === "Escape" || event.key === "?") {
          event.preventDefault();
          closeHelp(true);
        }
        return;
      }
      if (dayMenuOpenRef.current) {
        // The day list owns Escape and space/enter (button activation);
        // scrolling shortcuts wait until it closes.
        if (event.key === "Escape") {
          event.preventDefault();
          closeDayMenu(true);
        }
        return;
      }
      const count = countRef.current;
      // j/k pressed in quick succession must count from the in-flight target,
      // not from the stale card geometry mid-smooth-scroll.
      const current = targetRef.current ?? indexRef.current;
      switch (event.key) {
        case "Escape":
          event.preventDefault();
          onClose();
          break;
        case "ArrowDown":
        case "PageDown":
        case "j":
          event.preventDefault();
          setPlaying(false);
          jumpTo(current + 1);
          break;
        case "ArrowUp":
        case "PageUp":
        case "k":
          event.preventDefault();
          setPlaying(false);
          jumpTo(current - 1);
          break;
        case " ":
          event.preventDefault();
          toggleAuto();
          break;
        case "Home":
          event.preventDefault();
          setPlaying(false);
          jumpTo(0);
          break;
        case "End":
          event.preventDefault();
          setPlaying(false);
          jumpTo(count - 1);
          break;
        case "[":
        case "]": {
          if (groups.length < 2) break;
          event.preventDefault();
          const position = targetRef.current ?? indexRef.current;
          jumpToDay(groupIndexAt(groups, position) + (event.key === "]" ? 1 : -1));
          break;
        }
        case "o":
        case "O": {
          const post = orderedRef.current[Math.max(0, Math.min(count - 1, indexRef.current))];
          const url = post?.url ?? post?.shareUrl ?? null;
          if (url) window.open(url, "_blank", "noopener,noreferrer");
          break;
        }
        case "?":
          event.preventDefault();
          openHelp();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [jumpTo, jumpToDay, groups.length, onClose, toggleAuto, closeHelp, closeDayMenu, openHelp]);

  return (
    <div className="replay" role="dialog" aria-modal="true" aria-label={t("library.replay.dialogAria")}>
      <header className="replay-bar">
        <div className="replay-day-wrap" ref={dayMenuWrapRef}>
          <button
            ref={dayButtonRef}
            type="button"
            className="replay-date replay-date-btn ui-dropdown-trigger"
            aria-haspopup="dialog"
            aria-expanded={dayMenuOpen}
            aria-controls="replay-day-menu"
            aria-label={t("library.replay.jumpDayAria", { day: currentDayLabel })}
            title={t("library.replay.jumpDayTitle")}
            onClick={() => {
              if (dayMenuOpen) closeDayMenu();
              else {
                setPlaying(false);
                setDayMenuOpen(true);
              }
            }}
          >
            <span className="replay-date-label">{currentDayLabel}</span>
            <ChevronDownIcon className="ui-dropdown-chevron" />
          </button>
          {dayMenuOpen ? (
            <div
              id="replay-day-menu"
              className="replay-day-menu ui-dropdown-menu ui-dropdown-menu--left"
              role="dialog"
              aria-label={t("library.replay.dayMenuAria")}
            >
              {groups.map((group, groupIndex) => (
                <button
                  key={group.key}
                  type="button"
                  className="replay-day-option ui-dropdown-item"
                  aria-current={groupIndex === currentGroup ? "true" : undefined}
                  onClick={() => {
                    closeDayMenu(true);
                    jumpToDay(groupIndex);
                  }}
                >
                  <span className="replay-day-option-label ui-dropdown-label">{group.label}</span>
                  <span className="replay-day-option-count ui-dropdown-meta">{postCountLabel(group.posts.length)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <span className="replay-bar-sep" aria-hidden="true">
          ·
        </span>
        <span className="replay-count" aria-live="off">
          {formatCount(Math.min(index + 1, posts.length))} / {formatCount(posts.length)}
        </span>
        <div className="replay-progress" aria-hidden="true">
          <span style={{ transform: `scaleX(${progress})` }} />
        </div>
        <button
          type="button"
          className="btn btn-sm btn-ghost replay-auto"
          onClick={toggleAuto}
          aria-pressed={playing}
          aria-label={playing ? t("library.replay.pause") : t("library.shortcuts.replayAutoScroll")}
          title={t("library.replay.autoTitle")}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
          <span>{playing ? t("library.replay.pause") : t("library.shortcuts.replayAutoScroll")}</span>
        </button>
        <div className="replay-help-wrap" ref={helpWrapRef}>
          <button
            ref={helpButtonRef}
            type="button"
            className="icon-btn replay-tool"
            aria-label={t("library.shortcuts.title")}
            aria-haspopup="dialog"
            aria-expanded={helpOpen}
            aria-controls="replay-shortcuts"
            title={t("library.shortcuts.titleAttr")}
            onClick={() => {
              if (helpOpen) closeHelp();
              else openHelp();
            }}
            onKeyDown={(event) => {
              // A keyboard click must not also reach the window shortcut handler.
              if (event.key === " " || event.key === "Enter") event.stopPropagation();
            }}
          >
            <HelpIcon />
          </button>
          {helpOpen ? (
            <div
              id="replay-shortcuts"
              className="replay-help"
              role="dialog"
              aria-label={t("library.shortcuts.title")}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  closeHelp(true);
                } else if (event.key === " " || event.key === "Enter") {
                  // Let the focused button activate; stop space from toggling auto-scroll.
                  event.stopPropagation();
                }
              }}
            >
              <p className="replay-help-title">{t("library.shortcuts.title")}</p>
              <ul className="replay-help-list">
                {REPLAY_HELP_ROWS.map((row) => (
                  <li className="replay-help-row" key={row.labelKey}>
                    <span>{t(row.labelKey)}</span>
                    <span className="replay-help-keys">
                      {row.keys.map((key) => (
                        <kbd className="kbd" key={key}>
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
              <button
                ref={helpCloseRef}
                type="button"
                className="btn btn-sm replay-help-close"
                onClick={() => closeHelp(true)}
              >
                {t("library.shortcuts.gotIt")}
              </button>
            </div>
          ) : null}
        </div>
        <button
          ref={closeRef}
          type="button"
          className="icon-btn replay-close"
          onClick={onClose}
          aria-label={t("library.replay.close")}
        >
          <CloseIcon />
        </button>
      </header>

      <div
        className="replay-scroll"
        ref={scroller}
        onScroll={onScroll}
        onWheel={stopAuto}
        onTouchStart={stopAuto}
      >
        <div className="replay-feed">
          {groups.map((group) => (
            <section className="replay-day" key={group.key} aria-label={group.label}>
              <header className="replay-day-head">
                <span className="replay-day-label">{group.label}</span>
                <span className="replay-day-count">{postCountLabel(group.posts.length)}</span>
                {group.gap ? (
                  <span className="replay-gap">
                    <span>{group.gap}</span>
                  </span>
                ) : null}
              </header>
              {group.posts.map((post) => (
                <ReplayPost
                  key={post.id}
                  post={post}
                  position={positions.get(post.id) ?? 0}
                  onToggleSave={onToggleSave}
                  register={registerCard}
                />
              ))}
            </section>
          ))}
          <div className="replay-end">
            <span>
              {t(posts.length === 1 ? "library.replay.endOne" : "library.replay.end", {
                count: formatCount(posts.length),
              })}
            </span>
            <span className="replay-end-sep" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              className="replay-back-latest"
              onClick={() => {
                setPlaying(false);
                jumpTo(order === "oldest" ? countRef.current - 1 : 0);
              }}
            >
              {t("library.replay.backToLatest")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Small line glyphs for the footer stat line; the visible label lives in a title + sr-only. */
const STAT_GLYPH_PATHS: Record<string, ReadonlyArray<string>> = {
  views: [
    "M2.5 12s3.4-6.6 9.5-6.6 9.5 6.6 9.5 6.6-3.4 6.6-9.5 6.6S2.5 12 2.5 12Z",
    "M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z",
  ],
  reactions: [
    "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
  ],
  comments: [
    "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z",
  ],
  shares: ["M7 17 17 7", "M7 7h10v10"],
  reposts: ["m17 1 4 4-4 4", "M3 11V9a4 4 0 0 1 4-4h14", "m7 23-4-4 4-4", "M21 13v2a4 4 0 0 1-4 4H3"],
  collects: ["M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"],
};

function ReplayStatGlyph({ name }: { name: string }) {
  const paths = STAT_GLYPH_PATHS[name];
  if (!paths) return null;
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

const ReplayPost = memo(function ReplayPost({
  post,
  position,
  onToggleSave,
  register,
}: {
  post: CapturedPost;
  position: number;
  onToggleSave?: (post: CapturedPost) => void;
  register: (position: number, node: HTMLElement | null) => void;
}) {
  const { t, locale } = useLocale();
  const ago = useAgo();
  const [imageBroken, setImageBroken] = useState(false);
  const [avatarBroken, setAvatarBroken] = useState(false);
  const media = mediaForDisplay(post.media);
  const cover = media.find((item) => item.kind === "image") ?? media.find((item) => item.kind === "poster");
  const imageUrl = imageBroken ? undefined : safeImageSrc(cover?.url);
  // A post with remote media keeps its media slot even when the cover can't
  // load: hiding the figure entirely is what made replay look like the post
  // had no images at all.
  const hasMediaSlot = media.length > 0 || Boolean(cover);
  const avatarUrl = avatarBroken ? undefined : safeImageSrc(post.author.avatar);
  const isVideo = post.kind === "reel" || post.kind === "video" || media.some((item) => item.kind === "video");
  const url = post.url ?? post.shareUrl ?? null;
  const text = post.text.trim();
  const kindBadge = post.kind !== "post" && post.kind !== "unknown" ? kindLabel(post.kind) : null;
  const stats = statEntries(post);
  const ratio = cover?.width && cover?.height ? cover.width / cover.height : null;

  return (
    <article
      className="replay-post"
      ref={(node) => register(position, node)}
      aria-label={t("library.a11y.postRow", {
        author: post.author.name,
        platform: platformLabel(post.platform, post.context),
      })}
    >
      <header className="replay-post-head">
        {avatarUrl ? (
          <img
            className="replay-avatar"
            src={avatarUrl}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setAvatarBroken(true)}
          />
        ) : (
          <span className="replay-avatar replay-avatar--fallback" aria-hidden="true">
            {authorInitials(post.author.name)}
          </span>
        )}
        <div className="replay-who">
          <div className="replay-who-line">
            <span className="replay-author">{post.author.name}</span>
            {post.author.handle ? (
              <span className="replay-handle muted">@{post.author.handle.replace(/^@/, "")}</span>
            ) : null}
          </div>
          <div className="replay-who-meta">
            <PlatformChip platform={post.platform} context={post.context} />
            {post.isAd ? (
              <>
                <span className="replay-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="badge badge-ad">{t("library.badge.ad")}</span>
              </>
            ) : null}
            {kindBadge ? (
              <>
                <span className="replay-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="badge">{kindBadge}</span>
              </>
            ) : null}
            {post.context.sourceName ? (
              <>
                <span className="replay-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="replay-source">{post.context.sourceName}</span>
              </>
            ) : null}
            {post.quoted ? (
              <span
                className="quote-pill quote-pill--row"
                role="img"
                aria-label={t("library.quote.aria")}
                title={t("library.quote.title")}
              >
                “
              </span>
            ) : null}
            <time
              className="replay-time"
              dateTime={new Date(post.capturedAt).toISOString()}
              title={ago(post.capturedAt)}
            >
              {new Date(post.capturedAt).toLocaleString(locale, {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
          </div>
        </div>
      </header>

      {text ? <p className="replay-post-text">{text}</p> : null}

      {hasMediaSlot ? (
        <figure
          className={`replay-post-media${isVideo ? " is-video" : ""}${imageUrl ? "" : " is-unavailable"}`}
          style={imageUrl && ratio ? { aspectRatio: `${ratio}` } : undefined}
        >
          {imageUrl ? (
            <img
              src={imageUrl}
              alt={cover?.alt ?? ""}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setImageBroken(true)}
            />
          ) : (
            <MediaUnavailable note={t("library.media.failedNote")} />
          )}
          {isVideo && imageUrl ? (
            <span className="replay-play" aria-hidden="true">
              <PlayIcon />
            </span>
          ) : null}
          {media.length > 1 ? <span className="replay-media-count">{media.length}</span> : null}
        </figure>
      ) : null}

      {post.quoted ? <ReplayQuote quoted={post.quoted} /> : null}

      <footer className="replay-post-foot">
        {stats.length > 0 || post.viewMs > 0 ? (
          <span className="replay-stats">
            {stats.map((entry, index) => (
              <Fragment key={entry.key}>
                {index > 0 ? (
                  <span className="replay-stat-sep" aria-hidden="true">
                    ·
                  </span>
                ) : null}
                <span className="replay-stat" title={`${formatStatFull(entry.value)} ${entry.label}`}>
                  <ReplayStatGlyph name={entry.key} />
                  <span className="sr-only">{entry.label} </span>
                  {formatStatValue(entry.value)}
                </span>
              </Fragment>
            ))}
            {post.viewMs > 0 ? (
              <>
                {stats.length > 0 ? (
                  <span className="replay-stat-sep" aria-hidden="true">
                    ·
                  </span>
                ) : null}
                <span className="replay-stat replay-watched">
                  {t("library.replay.watched", { duration: formatDuration(post.viewMs) }).replace(/^[\s·]+/, "")}
                </span>
              </>
            ) : null}
          </span>
        ) : null}
        <span className="replay-post-actions">
          {onToggleSave ? (
            <button
              type="button"
              className={`icon-btn replay-action${post.saved ? " is-active" : ""}`}
              onClick={() => onToggleSave(post)}
              aria-pressed={post.saved}
              aria-label={post.saved ? t("library.common.saved") : t("library.common.save")}
              title={post.saved ? t("library.common.saved") : t("library.common.save")}
            >
              {post.saved ? <BookmarkFilledIcon /> : <BookmarkIcon />}
            </button>
          ) : null}
          {url ? (
            <a
              className="icon-btn replay-action"
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label={t("library.drawer.openOriginalAria", { author: post.author.name })}
              title={t("library.drawer.openOriginal")}
            >
              <ExternalIcon />
            </a>
          ) : null}
        </span>
      </footer>
    </article>
  );
});

function ReplayQuote({ quoted }: { quoted: QuotedRef }) {
  const { t } = useLocale();
  return (
    <div className={`replay-quote${quoted.unavailable ? " is-unavailable" : ""}`}>
      <div className="replay-quote-head">
        <span className="replay-quote-author">{quoted.author.name}</span>
        <PlatformChip platform={quoted.platform} />
        {quoted.unavailable ? <span className="badge">{t("library.quoted.unavailable")}</span> : null}
      </div>
      {quoted.text ? <p className="replay-quote-text">{quoted.text}</p> : null}
      {quoted.url ? (
        <a className="replay-quote-link" href={quoted.url} target="_blank" rel="noreferrer">
          {t("library.quoted.open")} <ExternalIcon />
        </a>
      ) : null}
    </div>
  );
}
