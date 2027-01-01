import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import { normalizeAuthorKey } from "@/lib/author";
import { browser } from "wxt/browser";
import {
  ARCHIVE_CHANNEL,
  addPostsToCollection,
  deleteCollection,
  deletePost,
  deletePosts,
  deleteProfile,
  deleteProfiles,
  deleteSavedSearch,
  getAllPosts,
  getAllProfiles,
  getCollections,
  getSavedSearches,
  importProfiles,
  importPosts,
  reconcileDefaultCollection,
  removePostsFromCollection,
  saveCollection,
  saveSavedSearch,
  updatePost,
  updatePosts,
  updateProfiles,
} from "@/lib/db";
import { DEFAULT_COLLECTION_ID, makeCollectionId } from "@/lib/collections";
import {
  addSavedPostToDefaultCollection,
  addSavedPostsToDefaultCollection,
  removeSavedPostFromDefaultCollection,
  removeSavedPostsFromDefaultCollection,
} from "@/lib/default-collection";
import { archiveToJson, archiveToMarkdown, downloadText, exportFilename } from "@/lib/export";
import {
  activityBuckets,
  collectFacets,
  collectTags,
  groupByDayInOrder,
  parseQuery,
  postSeenAt,
  searchPosts,
  type AdFilter,
  type ForumFilter,
  type MediaFilter,
  type SortKey,
} from "@/lib/search";
import { PLATFORMS, platformLabel } from "@/lib/platforms";
import { useLocale } from "@/lib/i18n";
import { formatCount } from "@/lib/time";
import type { CapturedPost, CapturedProfile, Collection, Platform, PostKind, SavedSearch } from "@/lib/types";
import {
  DEFAULT_LIBRARY_VIEW,
  layoutFromShortcutKey,
  parseLibraryLocation,
  type LibraryLayout,
  type LibraryLocationState,
  type LibraryRoute,
  type LibraryView,
  type ParsedLibraryLocation,
} from "@/lib/library-route";
import { filterVisitProfiles, mergeTimeline, visibleTimelinePosts } from "@/lib/timeline";
import { useMediaQuery, useToast } from "@/lib/ui/hooks";
import BrandMark from "@/lib/ui/BrandMark";
import {
  BookmarkIcon,
  CheckIcon,
  CloseIcon,
  DownloadIcon,
  HelpIcon,
  MenuIcon,
  PlayIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
} from "@/lib/ui/icons";
import {
  CollectionBanner,
  CollectionCreateDialog,
  CollectionEditDialog,
  CollectionEmptyState,
  CollectionPicker,
  type CollectionOrder,
} from "./Collections";
import { Digest } from "./Digest";
import FilterBar, { LAYOUT_OPTIONS } from "./FilterBar";
import FilterPanel from "./FilterPanel";
import ActiveFilters from "./ActiveFilters";
import { BulkTagDialog, type BulkTagChange } from "./BulkTagDialog";
import Gallery from "./Gallery";
import PostDrawer from "./PostDrawer";
import { PostExtrasBar } from "./PostExtrasBar";
import "./features.css";
import PostRow from "./PostRow";
import CompactList from "./CompactList";
import People from "./People";
import Replay from "./Replay";
import { SavedSearchDialog } from "./SavedSearches";
import SearchBar from "./SearchBar";
import { ShortcutsDialog } from "./ShortcutsDialog";
import Sidebar from "./Sidebar";
import Timeline from "./Timeline";
import { useLibraryLocation } from "./useLibraryLocation";
import {
  collectionPostCounts,
  describeSavedSearch,
  filtersFromState,
  makeSavedSearchId,
  postCountLabel,
  savedSearchMatches,
  visitPageCountLabel,
} from "./helpers";

const PAGE_SIZE = 80;
const VIEW_KEY = "aftersee:view";
const PEOPLE_VIEW_KEY = "aftersee:people-view";
type CollectionMembershipSnapshot = { collectionId: string; postIds: string[] }[];

/* The docked reading pane is resizable. 360px keeps a readable column of
   post text; the main stream never shrinks below 360px either. The chosen
   width is stored in localStorage and expressed to CSS as --dw-dock-pref. */
const PANE_WIDTH_KEY = "aftersee.pane-width";
const PANE_MIN = 360;
const PANE_MAX = 720;
const PANE_SIDEBAR = 250;
const PANE_MAIN_MIN = 360;

function clampPaneWidth(value: number, viewportWidth = window.innerWidth): number {
  const max = Math.max(PANE_MIN, Math.min(PANE_MAX, viewportWidth - PANE_SIDEBAR - PANE_MAIN_MIN));
  return Math.round(Math.min(Math.max(value, PANE_MIN), max));
}

function defaultPaneWidth(): number {
  return clampPaneWidth(Math.round(window.innerWidth * 0.34));
}

function readPaneWidth(): number {
  try {
    const raw = localStorage.getItem(PANE_WIDTH_KEY);
    if (raw !== null) {
      const stored = Number(raw);
      if (Number.isFinite(stored)) return clampPaneWidth(stored);
    }
  } catch {
    /* localStorage can be unavailable in tests */
  }
  return defaultPaneWidth();
}

function readView(): LibraryView {
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    if (stored === "compact" || stored === "gallery" || stored === "timeline" || stored === "profiles") {
      return stored;
    }
  } catch {
    /* localStorage can be unavailable in tests */
  }
  // The two-column card mosaic crops text posts too aggressively on a
  // phone. First-time phone readers start in the editorial timeline; an
  // explicit layout choice still wins on every later visit.
  return window.matchMedia?.("(max-width: 700px)").matches ? "timeline" : DEFAULT_LIBRARY_VIEW;
}

/** People default to the roster, unlike the card-grid default for posts. */
function readPeopleLayout(): LibraryLayout {
  try {
    const stored = localStorage.getItem(PEOPLE_VIEW_KEY);
    return stored === "compact" || stored === "gallery" || stored === "timeline" ? stored : "timeline";
  } catch {
    return "timeline";
  }
}

function boundsForDay(day: string): { since: number; until: number } | null {
  const parts = day.split("-").map(Number);
  if (parts.length !== 3) return null;
  const date = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  if (Number.isNaN(date.getTime())) return null;
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return { since: start.getTime(), until: end.getTime() };
}

export default function Library() {
  const { t } = useLocale();
  const initial = useRef<ParsedLibraryLocation>(
    parseLibraryLocation(window.location.hash, { fallbackView: readView() }),
  );
  const initialLocation = initial.current.state;
  const [posts, setPosts] = useState<CapturedPost[] | null>(null);
  const [profiles, setProfiles] = useState<CapturedProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(initialLocation.query);
  const deferredQuery = useDeferredValue(query);
  const [platformFilter, setPlatformFilter] = useState<Platform[]>([...initialLocation.platform]);
  const [authorFilter, setAuthorFilter] = useState<string[]>([...initialLocation.author]);
  const [kind, setKind] = useState<PostKind | "all">(initialLocation.kind);
  const [media, setMedia] = useState<MediaFilter>(initialLocation.media);
  const [ad, setAd] = useState<AdFilter>(initialLocation.ad);
  const [forum, setForum] = useState<ForumFilter>(initialLocation.forum);
  const [savedOnly, setSavedOnly] = useState(initialLocation.savedOnly);
  const [tag, setTag] = useState<string | null>(initialLocation.tag);
  const [quotedOnly, setQuotedOnly] = useState(initialLocation.quotedOnly);
  const [taggedOnly, setTaggedOnly] = useState(initialLocation.taggedOnly);
  const [dateFrom, setDateFrom] = useState(initialLocation.dateFrom ?? "");
  const [dateTo, setDateTo] = useState(initialLocation.dateTo ?? "");
  const [selectedDay, setSelectedDay] = useState<string | null>(initialLocation.day);
  const [since, setSince] = useState<number | null>(initialLocation.since);
  const [sort, setSort] = useState<SortKey>(initialLocation.sort);
  const [view, setView] = useState<LibraryView>(initialLocation.view);
  const [peopleLayout, setPeopleLayout] = useState<LibraryLayout>(readPeopleLayout);
  const [paneWidth, setPaneWidth] = useState<number>(readPaneWidth);
  const paneWidthRef = useRef(paneWidth);
  paneWidthRef.current = paneWidth;
  const paneDocked = useMediaQuery("(min-width: 1180px)");
  const [paneResizing, setPaneResizing] = useState(false);
  const paneDrag = useRef<{ startX: number; startWidth: number } | null>(null);
  // Switching between List / Expanded / Card is a cross-fade
  // between layouts instead of a hard swap. The browser snapshots the old
  // arrangement, React commits the new one inside the transition, then the
  // two crossfade (see ::view-transition in assets/base.css).
  const changeView = useCallback(
    (next: LibraryView) => {
      if (next === view) return;
      const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown };
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (doc.startViewTransition && !reduced) {
        doc.startViewTransition(() => {
          flushSync(() => setView(next));
        });
      } else {
        setView(next);
      }
    },
    [view],
  );
  const changePeopleLayout = useCallback(
    (next: LibraryLayout) => {
      if (next === peopleLayout) return;
      const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown };
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (doc.startViewTransition && !reduced) {
        doc.startViewTransition(() => {
          flushSync(() => setPeopleLayout(next));
        });
      } else {
        setPeopleLayout(next);
      }
    },
    [peopleLayout],
  );
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const savePaneWidth = useCallback((width: number) => {
    setPaneWidth(width);
    paneWidthRef.current = width;
    try {
      localStorage.setItem(PANE_WIDTH_KEY, String(width));
    } catch {
      /* localStorage can be unavailable in tests */
    }
  }, []);

  useEffect(() => {
    document.body.classList.toggle("is-resizing-pane", paneResizing);
    return () => document.body.classList.remove("is-resizing-pane");
  }, [paneResizing]);

  useEffect(() => {
    // A window shrink must not leave the stored width wider than the space
    // left over after the sidebar and a minimum-width stream.
    const onWindowResize = () => {
      const clamped = clampPaneWidth(paneWidthRef.current);
      if (clamped !== paneWidthRef.current) {
        setPaneWidth(clamped);
        paneWidthRef.current = clamped;
      }
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);

  const onPaneResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const pane = document.querySelector<HTMLElement>(".dw-backdrop.is-docked .drawer.dw-drawer");
    paneDrag.current = {
      startX: event.clientX,
      startWidth: pane ? pane.getBoundingClientRect().width : paneWidthRef.current,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setPaneResizing(true);
  };

  const onPaneResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = paneDrag.current;
    if (!drag) return;
    const next = clampPaneWidth(drag.startWidth + (drag.startX - event.clientX));
    setPaneWidth(next);
    paneWidthRef.current = next;
  };

  const onPaneResizeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!paneDrag.current) return;
    paneDrag.current = null;
    setPaneResizing(false);
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      /* pointer capture may already be gone */
    }
    try {
      localStorage.setItem(PANE_WIDTH_KEY, String(paneWidthRef.current));
    } catch {
      /* localStorage can be unavailable in tests */
    }
  };

  const onPaneResizeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = paneWidthRef.current - step;
    else if (event.key === "ArrowRight") next = paneWidthRef.current + step;
    else if (event.key === "Home") next = PANE_MIN;
    else if (event.key === "End") next = PANE_MAX;
    if (next === null) return;
    event.preventDefault();
    savePaneWidth(clampPaneWidth(next));
  };

  const resetPaneWidth = () => savePaneWidth(defaultPaneWidth());

  const [selectedId, setSelectedId] = useState<string | null>(initialLocation.postId);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [phoneMenuOpen, setPhoneMenuOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectedProfileIds, setSelectedProfileIds] = useState<Set<string>>(() => new Set());
  const [replayAt, setReplayAt] = useState<number | null>(null);
  const [replayStartId, setReplayStartId] = useState<string | null>(null);
  const [route, setRoute] = useState<LibraryRoute>(initialLocation.route);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(initialLocation.collectionId);
  const [collectionOrder, setCollectionOrder] = useState<CollectionOrder>(initialLocation.collectionOrder);
  const [activeSavedSearchId, setActiveSavedSearchId] = useState<string | null>(null);
  const [collectionDialog, setCollectionDialog] = useState<"create" | "edit" | null>(null);
  const [editingCollection, setEditingCollection] = useState<Collection | null>(null);
  const [searchDialog, setSearchDialog] = useState<"create" | "rename" | null>(null);
  const [renamingSearch, setRenamingSearch] = useState<SavedSearch | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [tagEditorOpen, setTagEditorOpen] = useState(false);
  const [focusIndex, setFocusIndex] = useState(-1);
  const [announce, setAnnounce] = useState("");
  const [quoteFilterIds, setQuoteFilterIds] = useState<string[] | null>(
    initialLocation.quoteFilterIds ? [...initialLocation.quoteFilterIds] : null,
  );

  const searchRef = useRef<HTMLInputElement>(null);
  const bulkExportRef = useRef<HTMLDetailsElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const phoneMenuRef = useRef<HTMLDivElement>(null);
  const phoneMenuButtonRef = useRef<HTMLButtonElement>(null);
  const focusedPostRef = useRef<CapturedPost | null>(null);
  const { toast, node: toastNode } = useToast();

  // Search, filtering, sorting and layout changes all produce a fresh
  // result set. Leave the reader at the top of that set instead of halfway
  // down a list that has just changed underneath them.
  const resultContextKey = [
    query,
    platformFilter.join(","),
    authorFilter.join(","),
    kind,
    media,
    ad,
    forum,
    String(savedOnly),
    tag ?? "",
    String(quotedOnly),
    String(taggedOnly),
    dateFrom,
    dateTo,
    quoteFilterIds?.join(",") ?? "",
    sort,
    selectedDay ?? "",
    activeCollectionId ?? "",
    activeSavedSearchId ?? "",
    view,
    peopleLayout,
  ].join("|");
  const lastResultContext = useRef(resultContextKey);
  useEffect(() => {
    if (lastResultContext.current === resultContextKey) return;
    lastResultContext.current = resultContextKey;
    window.scrollTo(0, 0);
  }, [resultContextKey]);

  // The phone navigation is a modal sheet: lock the page behind it, keep
  // keyboard focus inside it, and return focus to its opener on close.
  useEffect(() => {
    if (!phoneMenuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const menu = phoneMenuRef.current;
    const focusables = () =>
      Array.from(
        menu?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null);
    focusables()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPhoneMenuOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || !menu?.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = previousOverflow;
      phoneMenuButtonRef.current?.focus();
    };
  }, [phoneMenuOpen]);

  const load = useCallback(async () => {
    try {
      const [all, people, collectionRows, searchRows] = await Promise.all([
        getAllPosts(),
        getAllProfiles(),
        getCollections(),
        getSavedSearches(),
      ]);
      setPosts(all);
      setProfiles(people);
      setCollections(collectionRows);
      setSavedSearches(searchRows);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t("library.error.load"));
    }
  }, [t]);

  useEffect(() => {
    void load();

    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(ARCHIVE_CHANNEL) : null;
    if (channel) channel.onmessage = () => void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      channel?.close();
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const parsed = useMemo(() => parseQuery(deferredQuery), [deferredQuery]);
  const queryActive = deferredQuery.trim().length > 0;
  const filtersActive =
    platformFilter.length > 0 ||
    authorFilter.length > 0 ||
    kind !== "all" ||
    media !== "any" ||
    ad !== "any" ||
    forum !== "any" ||
    savedOnly ||
    tag !== null ||
    since !== null ||
    quotedOnly ||
    taggedOnly ||
    dateFrom !== "" ||
    dateTo !== "" ||
    quoteFilterIds !== null;
  const canSaveSearch = queryActive || filtersActive;

  /**
   * The queryActive value for which the automatic sort switch must be
   * skipped: a saved search or an explicit `sort=` in the URL already chose
   * the sort. Cleared by the sort effect when it consumes it.
   */
  const skipAutoSortFor = useRef<boolean | null>(null);
  /** Tracks the last queryActive the effect reacted to (StrictMode-safe). */
  const previousQueryActive = useRef(queryActive);

  /**
   * Writes a parsed URL location back into the library's React state. This
   * is the inverse of `locationState` below and the entry point for
   * back/forward navigation.
   */
  const applyLocation = (location: ParsedLibraryLocation) => {
    const next = location.state;
    setView(next.view);
    setRoute(next.route);
    setQuery(next.query);
    setSelectedDay(next.day);
    setSince(next.since);
    setSelectedId(next.postId);
    setActiveCollectionId(next.collectionId);
    setSavedOnly(next.savedOnly);
    // A history restore for closing a post must not replace unchanged filter
    // arrays: their identity drives the positional keyboard-focus reset.
    setPlatformFilter((current) =>
      current.length === next.platform.length && current.every((value, index) => value === next.platform[index])
        ? current
        : next.platform,
    );
    setAuthorFilter((current) =>
      current.length === next.author.length && current.every((value, index) => value === next.author[index])
        ? current
        : next.author,
    );
    setKind(next.kind);
    setMedia(next.media);
    setAd(next.ad);
    setForum(next.forum);
    setTag(next.tag);
    setQuotedOnly(next.quotedOnly);
    setTaggedOnly(next.taggedOnly);
    setDateFrom(next.dateFrom ?? "");
    setDateTo(next.dateTo ?? "");
    setSort(next.sort);
    setQuoteFilterIds(next.quoteFilterIds ? [...next.quoteFilterIds] : null);
    setCollectionOrder(next.collectionOrder);
    const nextQueryActive = next.query.trim().length > 0;
    skipAutoSortFor.current =
      location.explicitSort && nextQueryActive !== queryActive ? nextQueryActive : null;
  };

  const locationState = useMemo<LibraryLocationState>(
    () => ({
      view,
      route,
      query,
      day: selectedDay,
      since,
      postId: selectedId,
      collectionId: activeCollectionId,
      savedOnly,
      platform: platformFilter,
      author: authorFilter,
      kind,
      media,
      ad,
      forum,
      tag,
      quotedOnly,
      taggedOnly,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      sort,
      quoteFilterIds,
      collectionOrder,
    }),
    [
      view,
      route,
      query,
      selectedDay,
      since,
      selectedId,
      activeCollectionId,
      savedOnly,
      platformFilter,
      authorFilter,
      kind,
      media,
      ad,
      forum,
      tag,
      quotedOnly,
      taggedOnly,
      dateFrom,
      dateTo,
      sort,
      quoteFilterIds,
      collectionOrder,
    ],
  );
  useLibraryLocation(locationState, applyLocation, readView);

  const activeCollection = useMemo(
    () => (activeCollectionId ? collections.find((entry) => entry.id === activeCollectionId) ?? null : null),
    [collections, activeCollectionId],
  );
  const postIdSet = useMemo(() => new Set((posts ?? []).map((post) => post.id)), [posts]);
  // How many posts of the active collection still exist in the library. This is
  // independent from search/filters, so "kept" and "missing" stay honest while
  // the user narrows the view.
  const collectionKeptCount = useMemo(
    () => (activeCollection ? activeCollection.postIds.filter((id) => postIdSet.has(id)).length : 0),
    [activeCollection, postIdSet],
  );
  const activeSavedSearch = useMemo(
    () => (activeSavedSearchId ? savedSearches.find((entry) => entry.id === activeSavedSearchId) ?? null : null),
    [savedSearches, activeSavedSearchId],
  );
  const filterState = useMemo(
    () => ({
      platformFilter,
      authorFilter,
      kind,
      media,
      ad,
      forum,
      savedOnly,
      tag,
      since,
      sort,
      quotedOnly,
      taggedOnly,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      quoteFilterIds,
    }),
    [
      platformFilter,
      authorFilter,
      kind,
      media,
      ad,
      forum,
      savedOnly,
      tag,
      since,
      sort,
      quotedOnly,
      taggedOnly,
      dateFrom,
      dateTo,
      quoteFilterIds,
    ],
  );
  const savedSearchModified = activeSavedSearch
    ? selectedDay !== null || !savedSearchMatches(activeSavedSearch, query, filterState)
    : false;

  const dayBounds = useMemo(() => (selectedDay ? boundsForDay(selectedDay) : null), [selectedDay]);
  const dateBounds = useMemo(() => {
    const from = dateFrom ? boundsForDay(dateFrom) : null;
    const to = dateTo ? boundsForDay(dateTo) : null;
    if (!from && !to) return null;
    return { since: from?.since ?? null, until: to?.until ?? null };
  }, [dateFrom, dateTo]);

  const effectiveSort: SortKey = queryActive ? sort : sort === "relevance" ? "seen" : sort;
  const seenSort = effectiveSort === "seen";

  const matchedAll = useMemo(() => {
    const uiSince = dayBounds?.since ?? dateBounds?.since ?? null;
    const uiUntil = dayBounds?.until ?? dateBounds?.until ?? null;
    const base = searchPosts(posts ?? [], {
      text: deferredQuery,
      platforms: platformFilter,
      authors: authorFilter,
      kinds: kind === "all" ? [] : [kind],
      media,
      ad,
      forum,
      savedOnly,
      taggedOnly,
      quotedOnly,
      tags: tag ? [tag] : [],
      since: seenSort ? since : (uiSince ?? since ?? null),
      until: seenSort ? null : uiUntil,
      seenSince: seenSort ? uiSince : null,
      seenUntil: seenSort ? uiUntil : null,
      sort: effectiveSort,
    });
    const scoped = quoteFilterIds ? base.filter((entry) => quoteFilterIds.includes(entry.post.id)) : base;
    if (!activeCollection) return scoped;
    const allowed = new Set(activeCollection.postIds);
    const inside = scoped.filter((entry) => allowed.has(entry.post.id));
    if (collectionOrder === "collection") {
      const rank = new Map(activeCollection.postIds.map((id, index) => [id, index]));
      inside.sort((a, b) => (rank.get(a.post.id) ?? 0) - (rank.get(b.post.id) ?? 0));
    }
    return inside;
  }, [
    posts,
    deferredQuery,
    platformFilter,
    authorFilter,
    kind,
    media,
    ad,
    forum,
    savedOnly,
    tag,
    taggedOnly,
    quotedOnly,
    dayBounds,
    dateBounds,
    since,
    sort,
    queryActive,
    activeCollection,
    collectionOrder,
    quoteFilterIds,
  ]);

  const results = useMemo(() => matchedAll.map((entry) => entry.post), [matchedAll]);
  const groups = useMemo(
    () => groupByDayInOrder(results, undefined, seenSort ? postSeenAt : undefined),
    [results, seenSort],
  );
  const postOnlyFiltersActive =
    kind !== "all" ||
    media !== "any" ||
    ad !== "any" ||
    forum !== "any" ||
    savedOnly ||
    tag !== null ||
    quotedOnly ||
    taggedOnly ||
    quoteFilterIds !== null;
  // Author-page visits are part of the normal timeline only while browsing
  // posts. Search, a collection, selection mode, and every post-only facet
  // keep the list a pure post list.
  const timelineVisits = useMemo(() => {
    if (
      view !== "timeline" ||
      route !== "library" ||
      queryActive ||
      selecting ||
      activeCollection ||
      postOnlyFiltersActive
    ) {
      return [];
    }
    return filterVisitProfiles(profiles ?? [], {
      platforms: platformFilter,
      authors: authorFilter,
      since: dayBounds?.since ?? dateBounds?.since ?? since ?? null,
      until: dayBounds?.until ?? dateBounds?.until ?? null,
    });
  }, [
    profiles,
    view,
    route,
    queryActive,
    selecting,
    activeCollection,
    postOnlyFiltersActive,
    platformFilter,
    authorFilter,
    dayBounds,
    dateBounds,
    since,
  ]);
  const timelineGroups = useMemo(
    () => mergeTimeline(groups, timelineVisits, effectiveSort),
    [groups, timelineVisits, effectiveSort],
  );
  const facetPosts = useMemo(() => {
    if (!activeCollection) return posts ?? [];
    const allowed = new Set(activeCollection.postIds);
    return (posts ?? []).filter((post) => allowed.has(post.id));
  }, [posts, activeCollection]);
  const facets = useMemo(() => collectFacets(facetPosts), [facetPosts]);
  const tagChoices = useMemo(() => collectTags(posts ?? []).map((entry) => entry.tag), [posts]);
  const profileTagChoices = useMemo(() => {
    const counts = new Map<string, number>();
    for (const profile of profiles ?? []) {
      for (const tag of profile.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return Array.from(counts.keys()).sort((a, b) => a.localeCompare(b));
  }, [profiles]);
  const allTagChoices = useMemo(
    () => Array.from(new Set([...tagChoices, ...profileTagChoices])),
    [tagChoices, profileTagChoices],
  );
  const peopleSelection = view === "profiles" && route === "library";
  const filteredProfiles = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    return (profiles ?? [])
      .filter((profile) => platformFilter.length === 0 || platformFilter.includes(profile.platform))
      .filter((profile) =>
        needle.length === 0
          ? true
          : [profile.name, profile.handle, profile.bio, platformLabel(profile.platform), ...(profile.tags ?? [])]
              .filter(Boolean)
              .some((value) => value!.toLowerCase().includes(needle)),
      );
  }, [profiles, platformFilter, deferredQuery]);
  const buckets = useMemo(() => {
    const list = posts ?? [];
    let earliest = Number.POSITIVE_INFINITY;
    for (const post of list) if (post.capturedAt && post.capturedAt < earliest) earliest = post.capturedAt;
    if (!Number.isFinite(earliest)) return activityBuckets(list);
    // The calendar can page back through any month, so it needs the full
    // archive span rather than the default 12-week window.
    const span = Math.ceil((Date.now() - earliest) / 86_400_000) + 2;
    return activityBuckets(list, Math.max(84, span), undefined, seenSort ? postSeenAt : undefined);
  }, [posts, seenSort]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    // A narrowed view must never leave hidden posts selected for bulk actions.
    setSelectedIds((current) => (current.size === 0 ? current : new Set<string>()));
    setSelectedProfileIds((current) => (current.size === 0 ? current : new Set<string>()));
  }, [
    deferredQuery,
    platformFilter,
    authorFilter,
    kind,
    media,
    ad,
    forum,
    savedOnly,
    tag,
    quotedOnly,
    taggedOnly,
    dateFrom,
    dateTo,
    selectedDay,
    since,
    sort,
    quoteFilterIds,
  ]);

  useEffect(() => {
    // A selection belongs to the list it was made in. View and route changes
    // must not leave post ids acting on people (or the other way around).
    setSelecting(false);
    setSelectedIds((current) => (current.size === 0 ? current : new Set<string>()));
    setSelectedProfileIds((current) => (current.size === 0 ? current : new Set<string>()));
    setBulkTagOpen(false);
  }, [view, route]);

  useEffect(() => {
    // Searching defaults to relevance; browsing defaults to recently seen.
    // Only a change of queryActive triggers the switch: the URL parser has
    // already chosen the sort for the first render (including an explicit
    // `sort=`), and StrictMode re-running this effect must not re-judge it.
    const changed = previousQueryActive.current !== queryActive;
    previousQueryActive.current = queryActive;
    if (!changed) return;
    if (skipAutoSortFor.current === queryActive) {
      // A saved search or the URL just restored this value (and possibly an
      // explicit sort); don't second-guess it.
      skipAutoSortFor.current = null;
      return;
    }
    skipAutoSortFor.current = null;
    if (queryActive) {
      setSort((current) => (current === "seen" || current === "recent" ? "relevance" : current));
    } else setSort((current) => (current === "relevance" ? "seen" : current));
  }, [queryActive]);

  const openReplay = useCallback((startId: string | null = null) => {
    setSelecting(false);
    setSelectedIds(new Set());
    setReplayStartId(startId);
    setReplayAt(0);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (replayAt !== null || selectedId || filtersOpen) return;
      if ((event.key === "r" || event.key === "R") && results.length > 0) {
        event.preventDefault();
        openReplay(focusedPostRef.current?.id ?? null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtersOpen, replayAt, results.length, selectedId, openReplay]);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // Layout preference is optional.
    }
  }, [view]);

  useEffect(() => {
    try {
      localStorage.setItem(PEOPLE_VIEW_KEY, peopleLayout);
    } catch {
      // Layout preference is optional.
    }
  }, [peopleLayout]);

  const selected = useMemo(
    () => (selectedId ? posts?.find((post) => post.id === selectedId) ?? null : null),
    [posts, selectedId],
  );
  const selectedIndex = useMemo(
    () => (selected ? results.findIndex((post) => post.id === selected.id) : -1),
    [results, selected],
  );
  const bulkSelection = useMemo(() => {
    const list = (posts ?? []).filter((post) => selectedIds.has(post.id));
    let commonTags: string[] = list.length > 0 ? [...(list[0].tags ?? [])] : [];
    for (const post of list.slice(1)) {
      const tags = new Set(post.tags ?? []);
      commonTags = commonTags.filter((value) => tags.has(value));
    }
    return { posts: list, commonTags, allSaved: list.length > 0 && list.every((post) => post.saved) };
  }, [posts, selectedIds]);
  const bulkProfileSelection = useMemo(() => {
    const list = (profiles ?? []).filter((profile) => selectedProfileIds.has(profile.id));
    let commonTags: string[] = list.length > 0 ? [...(list[0].tags ?? [])] : [];
    for (const profile of list.slice(1)) {
      const tags = new Set(profile.tags ?? []);
      commonTags = commonTags.filter((value) => tags.has(value));
    }
    return {
      profiles: list,
      commonTags,
      allSaved: list.length > 0 && list.every((profile) => profile.saved),
    };
  }, [profiles, selectedProfileIds]);
  const bulkCount = peopleSelection ? bulkProfileSelection.profiles.length : selectedIds.size;
  const bulkTotal = peopleSelection ? filteredProfiles.length : results.length;
  const bulkAllSaved = peopleSelection ? bulkProfileSelection.allSaved : bulkSelection.allSaved;
  const bulkCommonTags = peopleSelection ? bulkProfileSelection.commonTags : bulkSelection.commonTags;
  const postAuthors = useMemo(() => new Set((posts ?? []).map((post) => post.authorKey)), [posts]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Modals own the keyboard; never move focus behind them.
      if (document.querySelector(".drawer, .sk-modal-backdrop, .replay, .filter-panel")) return;
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select, [contenteditable='true']"));
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (event.key === "/" && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!selecting) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector(".drawer")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setSelecting(false);
        setSelectedIds(new Set());
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selecting]);

  const openPost = (post: CapturedPost) => {
    setSelectedId(post.id);
  };

  const closePost = useCallback(() => {
    setSelectedId(null);
  }, []);

  const patchPost = (id: string, patch: Partial<CapturedPost>) => {
    setPosts((current) => current?.map((post) => (post.id === id ? { ...post, ...patch } : post)) ?? current);
  };

  const handleToggleSave = async (post: CapturedPost) => {
    // Ignore a second click while the first save is still being written: both
    // would read the same `saved` snapshot and the toggle would not toggle.
    if (savingIds.current.has(post.id)) return;
    savingIds.current.add(post.id);
    try {
      const next = await updatePost(post.id, { saved: !post.saved });
      if (next) {
        patchPost(post.id, { saved: next.saved });
        const touched = next.saved
          ? await addSavedPostToDefaultCollection(post.id, t("library.collections.defaultName"))
          : await removeSavedPostFromDefaultCollection(post.id);
        if (touched) setCollections(await getCollections());
        toast(next.saved ? t("library.toast.saved") : t("library.toast.unsaved"));
      }
    } finally {
      savingIds.current.delete(post.id);
    }
  };

  const handleSaveTags = async (post: CapturedPost, tags: string[]) => {
    const next = await updatePost(post.id, { tags });
    if (next) patchPost(post.id, { tags: next.tags });
  };

  /**
   * Deleting is reversible for a few seconds: the removed records are kept in
   * the closure and written back through the same import path a backup uses, so
   * an accidental delete costs one click instead of the only copy.
   */
  const collectionMembershipsFor = (ids: Set<string>): CollectionMembershipSnapshot =>
    collections
      .map((collection) => ({
        collectionId: collection.id,
        postIds: collection.postIds.filter((id) => ids.has(id)),
      }))
      .filter((entry) => entry.postIds.length > 0);

  const restoreDeleted = useCallback(
    async (records: CapturedPost[], memberships: CollectionMembershipSnapshot = []) => {
      try {
        await importPosts(records);
        // Deleting a post prunes its id from every collection. Undo has to put
        // those memberships back explicitly — the post record itself does not
        // carry custom-collection membership. The default collection is
        // reconciled as well, in case the saved flag says more than the
        // membership snapshot did.
        for (const membership of memberships) {
          await addPostsToCollection(membership.collectionId, membership.postIds);
        }
        await reconcileDefaultCollection();
        await load();
        toast(
          records.length === 1
            ? t("library.toast.restoredOne")
            : t("library.toast.restored", { count: formatCount(records.length) }),
        );
      } catch {
        toast(t("library.toast.restoreFailed"));
      }
    },
    [load, toast, t],
  );

  const handleDelete = async (post: CapturedPost) => {
    const memberships = collectionMembershipsFor(new Set([post.id]));
    await deletePost(post.id);
    setPosts((current) => current?.filter((item) => item.id !== post.id) ?? current);
    setCollections((current) =>
      current.map((collection) => ({
        ...collection,
        postIds: collection.postIds.filter((id) => id !== post.id),
      })),
    );
    closePost();
    toast(t("library.toast.deletedOne"), {
      action: {
        label: t("library.common.undo"),
        onAction: () => void restoreDeleted([post], memberships),
      },
    });
  };

  /** Undo puts the exact profile records back through the import path. */
  const restoreProfiles = useCallback(
    async (records: CapturedProfile[]) => {
      if (records.length === 0) return;
      try {
        await importProfiles(records);
        await load();
        toast(
          records.length === 1
            ? t("library.people.restored", { name: records[0]!.name })
            : t("library.people.restoredMany", { count: formatCount(records.length) }),
        );
      } catch {
        toast(
          records.length === 1
            ? t("library.people.restoreFailed")
            : t("library.people.restoreManyFailed"),
        );
      }
    },
    [load, toast, t],
  );
  const restoreProfile = useCallback(
    async (profile: CapturedProfile) => restoreProfiles([profile]),
    [restoreProfiles],
  );

  const handleDeleteProfile = async (profile: CapturedProfile) => {
    try {
      await deleteProfile(profile.id);
    } catch {
      toast(t("library.people.deleteFailed"));
      return;
    }
    setProfiles((current) => current?.filter((item) => item.id !== profile.id) ?? current);
    setSelectedProfileIds((current) => {
      if (!current.has(profile.id)) return current;
      const next = new Set(current);
      next.delete(profile.id);
      return next;
    });
    toast(t("library.people.deleted", { name: profile.name }), {
      action: {
        label: t("library.common.undo"),
        onAction: () => void restoreProfile(profile),
      },
    });
  };

  const handleToggleProfileSaved = async (profile: CapturedProfile) => {
    try {
      const updated = await updateProfiles([profile.id], { saved: !profile.saved });
      const row = updated[0];
      if (!row) return;
      setProfiles((current) => current?.map((item) => (item.id === row.id ? row : item)) ?? current);
      toast(
        row.saved
          ? t("library.people.savedOne", { name: row.name })
          : t("library.people.unsavedOne", { name: row.name }),
      );
    } catch {
      toast(t("library.people.saveFailed"));
    }
  };

  const handleEditProfileTags = (profile: CapturedProfile) => {
    // The bulk tag dialog already handles a single record beautifully; in
    // People it edits profile tags without touching the person's posts.
    setSelectedProfileIds(new Set([profile.id]));
    setBulkTagOpen(true);
  };

  const toggleSelect = (post: CapturedPost) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(post.id)) next.delete(post.id);
      else next.add(post.id);
      return next;
    });
  };

  const toggleProfileSelect = (profile: CapturedProfile) => {
    setSelectedProfileIds((current) => {
      const next = new Set(current);
      if (next.has(profile.id)) next.delete(profile.id);
      else next.add(profile.id);
      return next;
    });
  };

  const enterSelection = () => {
    setSelectedIds(new Set());
    setSelectedProfileIds(new Set());
    setSelecting(true);
  };

  const exitSelection = () => {
    setSelecting(false);
    setSelectedIds(new Set());
    setSelectedProfileIds(new Set());
    setBulkTagOpen(false);
  };

  const selectAllResults = () => {
    if (peopleSelection) setSelectedProfileIds(new Set(filteredProfiles.map((profile) => profile.id)));
    else setSelectedIds(new Set(results.map((post) => post.id)));
  };

  const deleteSelectedProfiles = async () => {
    const ids = Array.from(selectedProfileIds);
    if (ids.length === 0) return;
    const doomed = new Set(ids);
    const removed = (profiles ?? []).filter((profile) => doomed.has(profile.id));
    if (removed.length === 0) return;
    if (
      removed.length > 1 &&
      !window.confirm(t("library.people.deleteConfirmMany", { count: formatCount(removed.length) }))
    ) {
      return;
    }
    try {
      await deleteProfiles(removed.map((profile) => profile.id));
      setProfiles((current) => current?.filter((profile) => !doomed.has(profile.id)) ?? current);
      exitSelection();
      toast(
        removed.length === 1
          ? t("library.people.deleted", { name: removed[0]!.name })
          : t("library.people.deletedMany", { count: formatCount(removed.length) }),
        {
          action: {
            label: t("library.common.undo"),
            onAction: () => void restoreProfiles(removed),
          },
        },
      );
    } catch {
      toast(
        removed.length === 1
          ? t("library.people.deleteFailed")
          : t("library.people.deleteManyFailed"),
      );
    }
  };

  const deleteSelected = async () => {
    if (peopleSelection) return deleteSelectedProfiles();
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const doomed = new Set(ids);
    const removed = (posts ?? []).filter((post) => doomed.has(post.id));
    const memberships = collectionMembershipsFor(doomed);
    // Bulk deletes still ask first: the toast undo window is short, and a
    // mis-click on "select all" should not depend on noticing a toast.
    if (
      !window.confirm(
        ids.length === 1
          ? t("library.confirm.deleteOne")
          : t("library.confirm.deleteMany", { count: formatCount(ids.length) }),
      )
    ) {
      return;
    }
    try {
      await deletePosts(ids);
      setPosts((current) => current?.filter((post) => !doomed.has(post.id)) ?? current);
      setCollections((current) =>
        current.map((collection) => ({
          ...collection,
          postIds: collection.postIds.filter((id) => !doomed.has(id)),
        })),
      );
      if (selectedId && doomed.has(selectedId)) closePost();
      exitSelection();
      toast(
        ids.length === 1
          ? t("library.toast.deleted")
          : t("library.toast.deletedMany", { count: formatCount(ids.length) }),
        {
          action: {
            label: t("library.common.undo"),
            onAction: () => void restoreDeleted(removed, memberships),
          },
        },
      );
    } catch {
      toast(t("library.toast.deleteFailed"));
    }
  };

  const bulkSaveSelected = async () => {
    if (peopleSelection) {
      const ids = Array.from(selectedProfileIds);
      if (ids.length === 0) return;
      const nextSaved = !bulkProfileSelection.allSaved;
      try {
        const updated = await updateProfiles(ids, { saved: nextSaved });
        if (updated.length === 0) return;
        const byId = new Map(updated.map((profile) => [profile.id, profile]));
        setProfiles((current) => current?.map((profile) => byId.get(profile.id) ?? profile) ?? current);
        toast(
          nextSaved
            ? updated.length === 1
              ? t("library.people.bulkSavedOne")
              : t("library.people.bulkSavedMany", { count: formatCount(updated.length) })
            : updated.length === 1
              ? t("library.people.bulkUnsavedOne")
              : t("library.people.bulkUnsavedMany", { count: formatCount(updated.length) }),
        );
      } catch {
        toast(t("library.people.bulkSaveFailed"));
      }
      return;
    }
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const nextSaved = !bulkSelection.allSaved;
    try {
      const updated = await updatePosts(ids, { saved: nextSaved });
      if (updated.length === 0) return;
      const byId = new Map(updated.map((post) => [post.id, post]));
      setPosts((current) => current?.map((post) => byId.get(post.id) ?? post) ?? current);
      if (nextSaved) {
        await addSavedPostsToDefaultCollection(
          updated.map((post) => post.id),
          t("library.collections.defaultName"),
        );
      } else {
        await removeSavedPostsFromDefaultCollection(updated.map((post) => post.id));
      }
      setCollections(await getCollections());
      toast(
        nextSaved
          ? updated.length === 1
            ? t("library.select.savedOne")
            : t("library.select.savedMany", { count: formatCount(updated.length) })
          : updated.length === 1
            ? t("library.select.unsavedOne")
            : t("library.select.unsavedMany", { count: formatCount(updated.length) }),
      );
    } catch {
      toast(t("library.select.updateFailed"));
    }
  };

  const applyBulkTags = async (change: BulkTagChange): Promise<boolean> => {
    if (peopleSelection) {
      const ids = Array.from(selectedProfileIds);
      if (ids.length === 0) return false;
      try {
        const updated = await updateProfiles(ids, { addTags: change.add, removeTags: change.remove });
        if (updated.length === 0) return false;
        const byId = new Map(updated.map((profile) => [profile.id, profile]));
        setProfiles((current) => current?.map((profile) => byId.get(profile.id) ?? profile) ?? current);
        setBulkTagOpen(false);
        if (!selecting) setSelectedProfileIds(new Set());
        toast(
          updated.length === 1
            ? t("library.people.tagsUpdatedOne")
            : t("library.people.tagsUpdatedMany", { count: formatCount(updated.length) }),
        );
        return true;
      } catch {
        return false;
      }
    }
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return false;
    try {
      const updated = await updatePosts(ids, { addTags: change.add, removeTags: change.remove });
      if (updated.length === 0) return false;
      const byId = new Map(updated.map((post) => [post.id, post]));
      setPosts((current) => current?.map((post) => byId.get(post.id) ?? post) ?? current);
      setBulkTagOpen(false);
      toast(
        updated.length === 1
          ? t("library.select.tagsUpdatedOne")
          : t("library.select.tagsUpdatedMany", { count: formatCount(updated.length) }),
      );
      return true;
    } catch {
      return false;
    }
  };

  const clearFilters = () => {
    exitSelection();
    setQuery("");
    setPlatformFilter([]);
    setAuthorFilter([]);
    setKind("all");
    setMedia("any");
    setAd("any");
    setForum("any");
    setSavedOnly(false);
    setTag(null);
    setQuotedOnly(false);
    setTaggedOnly(false);
    setDateFrom("");
    setDateTo("");
    setSelectedDay(null);
    setSince(null);
    setSort("seen");
    setQuoteFilterIds(null);
    setActiveSavedSearchId(null);
    setRoute("library");
    setFocusIndex(-1);
    setAnnounce("");
  };

  const resetFilters = () => {
    clearFilters();
    setActiveCollectionId(null);
  };

  /** Clear filter conditions only: keep search text, sort and the current view. */
  const clearFilterCriteria = () => {
    setPlatformFilter([]);
    setAuthorFilter([]);
    setKind("all");
    setMedia("any");
    setAd("any");
    setForum("any");
    setSavedOnly(false);
    setTag(null);
    setQuotedOnly(false);
    setTaggedOnly(false);
    setDateFrom("");
    setDateTo("");
    setSelectedDay(null);
    setSince(null);
    setQuoteFilterIds(null);
    setActiveSavedSearchId(null);
  };

  const pickDay = (day: string | null) => {
    setSelectedDay(day);
    setSince(null);
    if (day !== null) {
      setDateFrom("");
      setDateTo("");
    }
  };

  const changeDateRange = (from: string, to: string) => {
    setDateFrom(from);
    setDateTo(to);
    if (from || to) {
      setSelectedDay(null);
      setSince(null);
    }
  };

  const togglePlatform = (platform: Platform) => {
    setPlatformFilter((current) =>
      current.includes(platform) ? current.filter((item) => item !== platform) : [...current, platform],
    );
  };

  const toggleAuthor = (key: string) => {
    setAuthorFilter((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));
  };

  const filterByAuthor = (post: CapturedPost) => {
    if (!authorFilter.includes(post.authorKey)) setAuthorFilter([post.authorKey]);
    setFiltersOpen(false);
  };

  const showProfilePosts = (profile: CapturedProfile) => {
    const term = profile.handle || profile.name;
    // A person's timeline is a fresh scope: don't carry over hidden tag,
    // saved-only, author or quote filters from the previous view.
    clearFilters();
    setActiveCollectionId(null);
    setQuery(`from:${term}`);
    setView("timeline");
    setPlatformFilter([profile.platform]);
    setFiltersOpen(false);
  };

  const exportPosts = (
    format: "json" | "markdown",
    list: CapturedPost[] = results,
    scope: "view" | "selected" = "view",
  ) => {
    if (list.length === 0) {
      toast(t("library.export.nothing"));
      return;
    }
    const scopeLabel =
      scope === "selected"
        ? t(list.length === 1 ? "library.export.selectedOne" : "library.export.selected", {
            count: formatCount(list.length),
          })
        : t(list.length === 1 ? "library.export.currentViewOne" : "library.export.currentView", {
            count: formatCount(list.length),
          });
    if (format === "json") {
      downloadText(exportFilename("aftersee-archive", "json"), archiveToJson(list), "application/json");
    } else {
      downloadText(
        exportFilename("aftersee-archive", "md"),
        archiveToMarkdown(list, scopeLabel),
        "text/markdown",
      );
    }
    bulkExportRef.current?.removeAttribute("open");
    toast(
      t(list.length === 1 ? "library.export.exportedOne" : "library.export.exported", {
        count: formatCount(list.length),
      }),
    );
  };

  const todayCount = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return (posts ?? []).filter((post) => post.capturedAt >= start.getTime()).length;
  }, [posts]);

  const queryNotes = useMemo(() => {
    const notes: string[] = [];
    if (parsed.ad === "only") notes.push(t("library.query.adOnly"));
    if (parsed.ad === "exclude") notes.push(t("library.query.noAds"));
    if (parsed.media === "image") notes.push(t("library.query.hasImage"));
    if (parsed.media === "video") notes.push(t("library.query.hasVideo"));
    if (parsed.media === "none") notes.push(t("library.query.textOnly"));
    if (parsed.forum === "only") notes.push(t("library.query.groupsForums"));
    if (parsed.forum === "exclude") notes.push(t("library.query.mainFeeds"));
    if (parsed.platforms.length > 0) notes.push(parsed.platforms.join(", "));
    if (parsed.authorTerms.length > 0) notes.push(t("library.query.byAuthor", { names: parsed.authorTerms.join(" ") }));
    if (parsed.tags.length > 0) notes.push(`#${parsed.tags.join(" #")}`);
    return notes;
  }, [parsed, t]);

  const activeFilters =
    platformFilter.length +
    authorFilter.length +
    (kind !== "all" ? 1 : 0) +
    (media !== "any" ? 1 : 0) +
    (ad !== "any" ? 1 : 0) +
    (forum !== "any" ? 1 : 0) +
    (savedOnly ? 1 : 0) +
    (tag ? 1 : 0) +
    (quotedOnly ? 1 : 0) +
    (taggedOnly ? 1 : 0) +
    (dateFrom || dateTo ? 1 : 0) +
    (selectedDay ? 1 : 0) +
    (since ? 1 : 0) +
    (quoteFilterIds ? 1 : 0);

  const visible = results.slice(0, visibleCount);
  const totalPosts = groups.reduce((sum, group) => sum + group.posts.length, 0);
  const timelineTotal = results.length + timelineVisits.length;
  const hasMore = timelineTotal > visibleCount;

  const collectionCounts = useMemo(() => collectionPostCounts(collections, posts ?? []), [collections, posts]);
  const focusOrder = useMemo(
    () =>
      view === "timeline"
        ? visibleTimelinePosts(timelineGroups, visibleCount)
        : // Card and Compact both render the same visible slice of `results`.
          visible,
    [visible, view, timelineGroups, visibleCount],
  );
  const focusedPost = focusIndex >= 0 ? focusOrder[focusIndex] ?? null : null;
  focusedPostRef.current = focusedPost;
  const savingIds = useRef(new Set<string>());
  const quotedByCount = useMemo(
    () =>
      selected
        ? (posts ?? []).filter(
            (post) => post.quoted?.externalId === selected.externalId && post.platform === selected.platform,
          ).length
        : 0,
    [posts, selected],
  );

  /* --------------------------- collections --------------------------- */

  const createCollection = async (name: string, description = "", postIds: string[] = []): Promise<boolean> => {
    const now = Date.now();
    const saved = await saveCollection({
      id: makeCollectionId(name),
      name: name.trim(),
      description: description.trim() || undefined,
      postIds: [...postIds],
      createdAt: now,
      updatedAt: now,
    });
    if (!saved) {
      toast(t("library.collection.limitReached"));
      return false;
    }
    setCollections((current) => [saved, ...current.filter((entry) => entry.id !== saved.id)]);
    toast(t("library.collection.created", { name: saved.name }));
    return true;
  };

  const renameCollection = async (collection: Collection, name: string, description: string): Promise<boolean> => {
    const next = await saveCollection({
      ...collection,
      name: name.trim(),
      description: description.trim() || undefined,
      updatedAt: Date.now(),
    });
    if (!next) {
      toast(t("library.collection.renameFailed"));
      return false;
    }
    setCollections((current) => current.map((entry) => (entry.id === next.id ? next : entry)));
    toast(t("library.collection.renamed"));
    return true;
  };

  const removeCollection = async (collection: Collection) => {
    if (!window.confirm(t("library.collection.deleteConfirm", { name: collection.name }))) return;
    await deleteCollection(collection.id);
    setCollections((current) => current.filter((entry) => entry.id !== collection.id));
    if (collection.id === DEFAULT_COLLECTION_ID) {
      // Deleting the default collection clears every saved flag in the same
      // transaction; mirror that in the rendered posts so their bookmark
      // icons and filters do not keep claiming they are saved.
      setPosts(
        (current) => current?.map((post) => (post.saved ? { ...post, saved: false } : post)) ?? current,
      );
    }
    if (activeCollectionId === collection.id) setActiveCollectionId(null);
    toast(t("library.collection.deleted"));
  };

  const toggleCollectionPosts = async (collection: Collection, postIds: string[], member: boolean) => {
    // `member` means "every selected post is already in this collection", so
    // the click removes them; the opposite was swapped here, which made the
    // picker look dead (counts stayed 0 after adding).
    const next = member
      ? await removePostsFromCollection(collection.id, postIds)
      : await addPostsToCollection(collection.id, postIds);
    if (next) {
      setCollections((current) => current.map((entry) => (entry.id === next.id ? next : entry)));
      if (collection.id === activeCollectionId) {
        const remaining = new Set(next.postIds);
        setSelectedIds((current) => {
          if (current.size === 0) return current;
          const kept = Array.from(current).filter((id) => remaining.has(id));
          return kept.length === current.size ? current : new Set(kept);
        });
      }
      if (collection.id === DEFAULT_COLLECTION_ID) {
        const changed = new Set(postIds);
        const saved = !member;
        setPosts(
          (current) =>
            current?.map((post) => (changed.has(post.id) ? { ...post, saved } : post)) ?? current,
        );
      }
    }
  };

  /** Drag-free ordering: nudge one post up or down inside the open collection. */
  const moveCollectionPost = async (postId: string, direction: -1 | 1) => {
    if (!activeCollection) return;
    const index = activeCollection.postIds.indexOf(postId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= activeCollection.postIds.length) return;
    const postIds = [...activeCollection.postIds];
    const [moved] = postIds.splice(index, 1);
    if (moved === undefined) return;
    postIds.splice(nextIndex, 0, moved);
    const saved = await saveCollection({ ...activeCollection, postIds, updatedAt: Date.now() });
    if (!saved) {
      toast(t("library.collection.reorderFailed"));
      return;
    }
    setCollections((current) => current.map((entry) => (entry.id === saved.id ? saved : entry)));
    setCollectionOrder("collection");
    toast(direction < 0 ? t("library.collection.movedUp") : t("library.collection.movedDown"));
  };

  const openCollection = (collection: Collection) => {
    setActiveCollectionId(collection.id);
    setActiveSavedSearchId(null);
    setRoute("library");
    setSelectedDay(null);
    setSince(null);
    setDateFrom("");
    setDateTo("");
    setQuoteFilterIds(null);
    setQuery("");
    setSelecting(false);
    setSelectedIds(new Set());
    setVisibleCount(PAGE_SIZE);
    setFocusIndex(-1);
    setAnnounce("");
  };

  /* -------------------------- saved searches -------------------------- */

  const persistSavedSearch = async (existing: SavedSearch | null, name: string): Promise<boolean> => {
    const now = Date.now();
    const saved = await saveSavedSearch({
      id: existing?.id ?? makeSavedSearchId(),
      name: name.trim(),
      text: query.trim(),
      filters: filtersFromState(filterState),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    if (!saved) {
      toast(t("library.savedSearches.limitReached"));
      return false;
    }
    setSavedSearches((current) => [saved, ...current.filter((entry) => entry.id !== saved.id)]);
    setActiveSavedSearchId(saved.id);
    toast(
      existing
        ? t("library.savedSearches.updated", { name: saved.name })
        : t("library.savedSearches.savedAs", { name: saved.name }),
    );
    return true;
  };

  const applySavedSearch = (search: SavedSearch) => {
    // Only suppress the automatic sort change if this apply actually changes
    // whether a query is active; otherwise that stale latch would eat the
    // next real query's relevance switch.
    const nextQueryActive = search.text.trim().length > 0;
    skipAutoSortFor.current = nextQueryActive !== queryActive ? nextQueryActive : null;
    setQuery(search.text);
    setPlatformFilter(search.filters.platform ?? []);
    setAuthorFilter(search.filters.author ?? []);
    setKind(search.filters.kind ?? "all");
    setMedia(search.filters.media ?? "any");
    setAd(search.filters.ad ?? "any");
    setForum(search.filters.forum ?? "any");
    setSavedOnly(search.filters.savedOnly ?? false);
    setTag(search.filters.tag ?? null);
    setSince(typeof search.filters.since === "number" ? search.filters.since : null);
    setQuotedOnly(search.filters.quotedOnly === true);
    setTaggedOnly(search.filters.taggedOnly === true);
    setDateFrom(search.filters.dateFrom ?? "");
    setDateTo(search.filters.dateTo ?? "");
    setSort(search.filters.sort ?? "seen");
    setQuoteFilterIds(
      search.filters.quoteFilterIds?.length ? [...search.filters.quoteFilterIds] : null,
    );
    setSelectedDay(null);
    setActiveSavedSearchId(search.id);
    setActiveCollectionId(null);
    setRoute("library");
    setVisibleCount(PAGE_SIZE);
    setFiltersOpen(false);
    setFocusIndex(-1);
    setAnnounce("");
  };

  const removeSavedSearch = async (search: SavedSearch) => {
    if (!window.confirm(t("library.savedSearches.deleteConfirm", { name: search.name }))) return;
    await deleteSavedSearch(search.id);
    setSavedSearches((current) => current.filter((entry) => entry.id !== search.id));
    if (activeSavedSearchId === search.id) setActiveSavedSearchId(null);
    toast(t("library.savedSearches.deleted"));
  };

  const updateActiveSavedSearch = async () => {
    if (!activeSavedSearch) return;
    await persistSavedSearch(activeSavedSearch, activeSavedSearch.name);
  };

  /* ------------------------------ routes ------------------------------ */

  const openRoute = (next: LibraryRoute) => {
    setRoute(next);
    setSelecting(false);
    setSelectedIds(new Set());
    setFiltersOpen(false);
    setFocusIndex(-1);
    setAnnounce("");
    // Each route is its own page — start it at the top instead of inheriting
    // the (shorter) timeline's scroll offset.
    window.scrollTo(0, 0);
  };

  /* ----------------------------- keyboard ----------------------------- */

  const postElements = (): HTMLElement[] => {
    const root = streamRef.current;
    if (!root) return [];
    return Array.from(
      root.querySelectorAll<HTMLElement>(".post-row:not(.visit-row), .compact-item, .tile"),
    ).filter(
      (element) => !element.classList.contains("post-row--skeleton"),
    );
  };

  const clearFocusRing = () => {
    for (const element of postElements()) element.classList.remove("kbd-focused");
  };

  const moveFocus = (direction: 1 | -1) => {
    const elements = postElements();
    if (elements.length === 0) {
      setAnnounce(t("library.a11y.noPosts"));
      return;
    }
    const nextIndex =
      focusIndex < 0 ? (direction > 0 ? 0 : elements.length - 1) : (focusIndex + direction + elements.length) % elements.length;
    const index = Math.min(Math.max(nextIndex, 0), elements.length - 1);
    elements.forEach((element, elementIndex) => {
      element.tabIndex = elementIndex === index ? 0 : -1;
      element.classList.toggle("kbd-focused", elementIndex === index);
    });
    const element = elements[index];
    if (!element) return;
    element.focus();
    element.scrollIntoView({ block: "nearest" });
    setFocusIndex(index);
    setAnnounce(t("library.a11y.postPosition", { index: index + 1, total: elements.length }));
  };

  const shortcutHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  shortcutHandler.current = (event) => {
    const target = event.target as HTMLElement | null;
    const typing =
      !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const modalOpen = !!document.querySelector(".drawer, .sk-modal-backdrop, .replay, .filter-panel");

    if (event.key === "Escape") {
      if (modalOpen) return; // the modal owns its own Escape handling
      if (selecting) {
        setSelecting(false);
        setSelectedIds(new Set());
        return;
      }
      if (selectedId) {
        closePost();
        return;
      }
      if (focusIndex >= 0) {
        clearFocusRing();
        setFocusIndex(-1);
        setAnnounce("");
      }
      return;
    }

    if (typing || modalOpen || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.defaultPrevented) return;

    switch (event.key) {
      case "1":
      case "2":
      case "3":
        if (route !== "library") break;
        event.preventDefault();
        {
          const nextLayout = layoutFromShortcutKey(event.key);
          if (!nextLayout) break;
          if (view === "profiles") changePeopleLayout(nextLayout);
          else changeView(nextLayout);
        }
        break;
      case "j":
        event.preventDefault();
        moveFocus(1);
        break;
      case "k":
        event.preventDefault();
        moveFocus(-1);
        break;
      case "?":
        event.preventDefault();
        setShortcutsOpen(true);
        break;
      case "s":
        if (focusedPost) {
          event.preventDefault();
          void handleToggleSave(focusedPost);
        }
        break;
      case "t":
        if (focusedPost) {
          event.preventDefault();
          openPost(focusedPost);
          setTagEditorOpen(true);
        }
        break;
      case "x":
        if (focusedPost) {
          event.preventDefault();
          setSelecting(true);
          toggleSelect(focusedPost);
        }
        break;
      case "Enter":
        // Focused rows/cards handle Enter themselves; this is the fallback when
        // focus is on the roving item's container.
        if (focusedPost && !(target instanceof Element && target.closest(".post-row, .compact-item, .tile"))) {
          event.preventDefault();
          openPost(focusedPost);
        }
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => shortcutHandler.current(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const syncKeyboardFocus = () => {
      const active = document.activeElement;
      const root = streamRef.current;
      const row =
        active instanceof Element && root?.contains(active)
          ? active.closest<HTMLElement>(".post-row:not(.visit-row), .compact-item, .tile")
          : null;
      const index = row ? postElements().indexOf(row) : -1;
      if (!row || index < 0) {
        clearFocusRing();
        setFocusIndex(-1);
        return;
      }
      setFocusIndex(index);
      if (active !== row) {
        clearFocusRing();
        return;
      }
      // Returning from a dialog restores focus to the roving row itself, so
      // bring its keyboard ring and single-tab-stop state back with it.
      postElements().forEach((element, elementIndex) => {
        element.tabIndex = elementIndex === index ? 0 : -1;
        element.classList.toggle("kbd-focused", elementIndex === index);
      });
    };
    // Wait a microtask: a dialog unmounting restores focus during React's
    // commit, and state written synchronously from that focus event is lost.
    const scheduleSync = () => queueMicrotask(syncKeyboardFocus);
    document.addEventListener("focusin", scheduleSync);
    document.addEventListener("focusout", scheduleSync);
    return () => {
      document.removeEventListener("focusin", scheduleSync);
      document.removeEventListener("focusout", scheduleSync);
    };
  }, []);

  useEffect(() => {
    clearFocusRing();
    setFocusIndex(-1);
    setAnnounce("");
    // Focus points are positional; stale indexes must not point at another post.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    deferredQuery,
    platformFilter,
    authorFilter,
    kind,
    media,
    ad,
    forum,
    savedOnly,
    tag,
    selectedDay,
    since,
    sort,
    view,
    route,
    activeCollectionId,
    activeSavedSearchId,
  ]);

  const renderRow = (post: CapturedPost, showDay: boolean) => (
    <PostRow
      key={post.id}
      post={post}
      parsed={parsed}
      showDay={showDay}
      onOpen={openPost}
      onAuthor={filterByAuthor}
      onTag={(value) => setTag(value)}
      selecting={selecting}
      selected={selectedIds.has(post.id)}
      onToggleSelect={toggleSelect}
      timeMode={seenSort ? "seen" : "captured"}
    />
  );

  // The sidebar belongs to the archive, not to whichever layout or route is
  // open. Its platform list and counts always describe captured posts.
  const sidebarPlatforms = facets.platforms;

  /** Sidebar platform buttons filter in place; from Digest they return to the library first. */
  const sidebarTogglePlatform = (platform: Platform) => {
    togglePlatform(platform);
    if (route !== "library") setRoute("library");
  };
  const sidebarSelectAllPlatforms = () => {
    setPlatformFilter(sidebarPlatforms.map((entry) => entry.platform));
    if (route !== "library") setRoute("library");
  };
  const sidebarClearPlatforms = () => {
    setPlatformFilter([]);
    if (route !== "library") setRoute("library");
  };

  const sidebarProps = {
    postCount: posts?.length ?? 0,
    buckets,
    selectedDay,
    onSelectDay: pickDay,
    onReset: () => {
      resetFilters();
      changeView("timeline");
    },
    savedOnly,
    savedCount: (posts ?? []).filter((post) => post.saved).length,
    onSavedOnly: (value: boolean) => {
      setSavedOnly(value);
      if (view === "profiles") changeView("timeline");
      if (route !== "library") setRoute("library");
    },
    profilesActive: view === "profiles",
    profileCount: profiles?.length ?? 0,
    onPeople: () => {
      if (selecting) exitSelection();
      setSavedOnly(false);
      setRoute("library");
      changeView("profiles");
      setFiltersOpen(false);
    },
    collections,
    collectionCounts,
    activeCollectionId,
    onOpenCollection: openCollection,
    onRenameCollection: (collection: Collection) => {
      setEditingCollection(collection);
      setCollectionDialog("edit");
    },
    onDeleteCollection: (collection: Collection) => void removeCollection(collection),
    onCreateCollection: () => setCollectionDialog("create"),
    route,
    onDigest: () => openRoute("digest"),
    hasFilters: activeFilters > 0 || query.trim().length > 0,
    platformFacets: sidebarPlatforms,
    platformFilter,
    onTogglePlatform: sidebarTogglePlatform,
    onSelectAllPlatforms: sidebarSelectAllPlatforms,
    onClearPlatforms: sidebarClearPlatforms,
  };
  const activeLayout = view === "profiles" ? peopleLayout : view;

  return (
    <div className="app" style={{ "--dw-dock-pref": `${paneWidth}px` } as CSSProperties}>
      <Sidebar {...sidebarProps} />

      <main className="main">
        {route !== "digest" ? <h1 className="sr-only">{t("library.title")}</h1> : null}
        <header className="phonebar">
          <div className="phonebar-brand">
            <BrandMark size={24} />
            <span className="phonebar-wordmark">Aftersee</span>
          </div>
          <button
            type="button"
            className="phonebar-menu-btn"
            ref={phoneMenuButtonRef}
            onClick={() => setPhoneMenuOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={phoneMenuOpen}
            aria-controls="phone-menu"
          >
            <span>{t("library.phone.menu")}</span>
            <MenuIcon aria-hidden="true" />
          </button>
        </header>
        <header className="topbar">
          <div className="topline">
            <div className="mobile-brand">
              <BrandMark className="mark" />
              <span className="wordmark">Aftersee</span>
            </div>

            {route === "library" ? (
              <SearchBar value={query} onChange={setQuery} onSubmit={setQuery} inputRef={searchRef} />
            ) : null}

            <div className="top-actions">
              {route === "library" && view !== "profiles" && !selecting && results.length > 0 ? (
                <button
                  className="btn btn-sm replay-open"
                  onClick={() => openReplay()}
                  title={t("library.replay.title")}
                  aria-label={t("library.replay.aria")}
                >
                  <PlayIcon /> <span className="hide-sm">{t("library.replay.button")}</span>
                </button>
              ) : null}

              {route === "library" ? (
                <button
                  className={`btn btn-sm select-toggle${selecting ? " is-active" : ""}`}
                  onClick={() => (selecting ? exitSelection() : enterSelection())}
                  aria-pressed={selecting}
                  title={
                    selecting
                      ? t("library.select.leave")
                      : view === "profiles"
                        ? t("library.people.selecting")
                        : t("library.select.enter")
                  }
                  aria-label={
                    selecting
                      ? t("library.select.leave")
                      : view === "profiles"
                        ? t("library.people.selecting")
                        : t("library.select.enter")
                  }
                >
                  <CheckIcon />{" "}
                  <span className="hide-sm">{selecting ? t("library.common.done") : t("library.select.select")}</span>
                </button>
              ) : null}

              <div className="top-utility">
                <button
                  className="icon-btn"
                  onClick={() => setShortcutsOpen(true)}
                  title={t("library.shortcuts.titleAttr")}
                  aria-label={t("library.shortcuts.aria")}
                >
                  <HelpIcon />
                </button>

                <a
                  className="icon-btn"
                  href={browser.runtime.getURL("/options.html")}
                  target="_blank"
                  rel="noreferrer"
                  title={t("library.settings")}
                  aria-label={t("library.settings")}
                >
                  <SettingsIcon />
                </a>
              </div>
            </div>
          </div>

          {route === "library" ? (
            <>
              <FilterBar
                filtersOpen={filtersOpen}
                onOpenFilters={() => setFiltersOpen(true)}
                sort={sort}
                onSort={setSort}
                queryActive={queryActive}
                resultCount={view === "profiles" ? filteredProfiles.length : results.length}
                resultNoun={view === "profiles" ? "people" : "posts"}
                peopleMode={view === "profiles"}
                loading={posts === null}
                layout={view === "profiles" ? peopleLayout : view}
                onLayoutChange={(next) => {
                  if (view === "profiles") changePeopleLayout(next);
                  else changeView(next);
                }}
                activeFilters={activeFilters}
                savedSearchName={activeSavedSearch?.name ?? null}
                savedSearchModified={savedSearchModified}
                canSaveSearch={canSaveSearch}
                onSaveSearch={() => setSearchDialog("create")}
                onUpdateSavedSearch={() => void updateActiveSavedSearch()}
                onRenameSavedSearch={() => {
                  if (!activeSavedSearch) return;
                  setRenamingSearch(activeSavedSearch);
                  setSearchDialog("rename");
                }}
                onClearSavedSearch={() => setActiveSavedSearchId(null)}
              />

              <ActiveFilters
                platformFilter={platformFilter}
                onTogglePlatform={togglePlatform}
                authorFilter={authorFilter}
                authors={facets.authors}
                onToggleAuthor={toggleAuthor}
                kind={kind}
                onKind={setKind}
                media={media}
                onMedia={setMedia}
                ad={ad}
                onAd={setAd}
                forum={forum}
                onForum={setForum}
                savedOnly={savedOnly}
                onSavedOnly={setSavedOnly}
                tag={tag}
                onTag={setTag}
                quotedOnly={quotedOnly}
                onQuotedOnly={setQuotedOnly}
                taggedOnly={taggedOnly}
                onTaggedOnly={setTaggedOnly}
                dateFrom={dateFrom}
                dateTo={dateTo}
                onDateRange={changeDateRange}
                selectedDay={selectedDay}
                onSelectDay={pickDay}
                since={since}
                onClearSince={() => setSince(null)}
                quotedByIds={quoteFilterIds}
                onClearQuotedBy={() => setQuoteFilterIds(null)}
                onClearAll={clearFilterCriteria}
              />

              {since && !selectedDay ? (
                <div className="resume-banner">
                  <span>
                    {t(results.length === 1 ? "library.resume.bannerOne" : "library.resume.banner", {
                      count: formatCount(results.length),
                    })}
                  </span>
                  <button className="btn btn-sm btn-ghost" onClick={() => setSince(null)}>
                    {t("library.common.showEverything")}
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          {route === "library" && activeCollection ? (
            <CollectionBanner
              collection={activeCollection}
              foundCount={results.length}
              keptCount={collectionKeptCount}
              order={collectionOrder}
              onOrder={setCollectionOrder}
              onClose={() => setActiveCollectionId(null)}
            />
          ) : null}

          {route === "library" && quoteFilterIds ? (
            <div className="resume-banner">
              <span>
                {quoteFilterIds.length === 1
                  ? t("library.quoteBanner.one")
                  : t("library.quoteBanner.many", { count: formatCount(quoteFilterIds.length) })}
              </span>
              <button className="btn btn-sm btn-ghost" onClick={() => setQuoteFilterIds(null)}>
                {t("library.common.showEverything")}
              </button>
            </div>
          ) : null}
        </header>

        {route === "library" && selecting ? (
          <div className="bulkbar" role="region" aria-label={t("library.select.actionsAria")}>
            <span className="bulk-count">
              {bulkCount > 0
                ? t("library.select.count", { count: formatCount(bulkCount) })
                : peopleSelection
                  ? t("library.people.selecting")
                  : t("library.select.enter")}
            </span>
            <button className="btn btn-sm btn-ghost" onClick={selectAllResults} disabled={bulkTotal === 0}>
              {t("library.select.selectAll", { count: formatCount(bulkTotal) })}
            </button>
            {bulkCount > 0 ? (
              <button
                className="btn btn-sm btn-ghost"
                onClick={() =>
                  peopleSelection ? setSelectedProfileIds(new Set()) : setSelectedIds(new Set())
                }
              >
                {t("library.common.clear")}
              </button>
            ) : null}
            {!peopleSelection ? (
              <>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => setPickerOpen(true)}
                  disabled={bulkCount === 0}
                  title={t("library.select.addToCollectionTitle")}
                >
                  {t("library.select.addToCollection")}
                </button>
                {activeCollection ? (
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={() => void toggleCollectionPosts(activeCollection, Array.from(selectedIds), true)}
                    disabled={bulkCount === 0}
                    title={t("library.select.removeFromCollectionTitle")}
                  >
                    {t("library.select.removeFromCollection")}
                  </button>
                ) : null}
              </>
            ) : null}
            <button
              className="btn btn-sm btn-ghost"
              onClick={() => void bulkSaveSelected()}
              disabled={bulkCount === 0}
              title={
                peopleSelection
                  ? bulkAllSaved
                    ? t("library.people.bulkUnsaveTitle")
                    : t("library.people.bulkSaveTitle")
                  : bulkAllSaved
                    ? t("library.select.unsaveTitle")
                    : t("library.select.saveTitle")
              }
            >
              <BookmarkIcon /> {bulkAllSaved ? t("library.select.unsave") : t("library.select.save")}
            </button>
            <button
              className="btn btn-sm btn-ghost"
              onClick={() => setBulkTagOpen(true)}
              disabled={bulkCount === 0}
              title={peopleSelection ? t("library.people.bulkTag.buttonTitle") : t("library.select.tagTitle")}
            >
              {t("library.select.tag")}
            </button>
            {!peopleSelection && bulkCount > 0 ? (
              <details className="export-menu bulk-export" ref={bulkExportRef}>
                <summary
                  className="btn btn-sm btn-ghost"
                  aria-label={t("library.select.exportTitle")}
                  title={t("library.select.exportTitle")}
                >
                  <DownloadIcon /> {t("library.select.export")}
                </summary>
                <div className="export-panel">
                  <button onClick={() => exportPosts("json", bulkSelection.posts, "selected")}>
                    <strong>JSON</strong>
                    <span className="muted">{t("library.export.fullMeta")}</span>
                  </button>
                  <button onClick={() => exportPosts("markdown", bulkSelection.posts, "selected")}>
                    <strong>Markdown</strong>
                    <span className="muted">{t("library.export.readable")}</span>
                  </button>
                  <div className="export-note">
                    {t(
                      bulkSelection.posts.length === 1
                        ? "library.export.selectedCountOne"
                        : "library.export.selectedCount",
                      { count: formatCount(bulkSelection.posts.length) },
                    )}
                  </div>
                </div>
              </details>
            ) : null}
            <button className="btn btn-sm btn-danger" onClick={() => void deleteSelected()} disabled={bulkCount === 0}>
              <TrashIcon /> {t("library.common.delete")}
            </button>
            <button className="btn btn-sm btn-ghost bulk-done" onClick={exitSelection}>
              {t("library.common.done")}
            </button>
          </div>
        ) : null}

        <div className="stream" ref={streamRef}>
          {route === "digest" ? (
            <Digest
              posts={posts ?? []}
              onBack={() => openRoute("library")}
              onOpenPost={openPost}
              onSelectTag={(value) => {
                setTag(value);
                openRoute("library");
              }}
            />
          ) : error ? (
            <div className="empty">
              <h2 className="empty-title">{t("library.error.title")}</h2>
              <p className="muted">{error}</p>
              <button className="btn" onClick={() => void load()}>
                {t("library.common.tryAgain")}
              </button>
            </div>
          ) : posts === null ? (
            <div className="timeline" aria-hidden="true">
              {Array.from({ length: 5 }).map((_, index) => (
                <div className="post-row post-row--skeleton" key={index}>
                  <div className="skeleton-media" />
                  <div className="row-body">
                    <div className="skeleton-line skeleton-line--short" />
                    <div className="skeleton-line" />
                    <div className="skeleton-line" />
                  </div>
                </div>
              ))}
            </div>
          ) : view === "profiles" ? (
            <People
              profiles={filteredProfiles}
              layout={peopleLayout}
              queryActive={queryActive}
              postAuthors={postAuthors}
              onShowPosts={showProfilePosts}
              onDelete={(profile) => void handleDeleteProfile(profile)}
              selecting={selecting}
              selectedIds={selectedProfileIds}
              onToggleSelect={toggleProfileSelect}
              onToggleSaved={(profile) => void handleToggleProfileSaved(profile)}
              onEditTags={handleEditProfileTags}
              onClear={() => setQuery("")}
            />
          ) : posts.length === 0 && timelineVisits.length === 0 ? (
            <div className="empty empty--welcome">
              <BrandMark className="mark mark--large" />
              <h2 className="empty-title">{t("library.empty.welcomeTitle")}</h2>
              <p className="empty-copy">
                {t("library.empty.copyLead")}
                <strong>{t("library.empty.saveThisPage")}</strong>
                {t("library.empty.copyTail")}
              </p>
              <div className="empty-actions">
                <a className="btn btn-primary" href={browser.runtime.getURL("/options.html")} target="_blank" rel="noreferrer">
                  {t("library.empty.chooseFeeds")}
                </a>
                <a className="btn" href={browser.runtime.getURL("/welcome.html")} target="_blank" rel="noreferrer">
                  {t("library.empty.seeSetup")}
                </a>
              </div>
              <p className="empty-foot muted">{t("library.empty.foot", { today: todayCount })}</p>
            </div>
          ) : results.length === 0 && timelineVisits.length === 0 ? (
            activeCollection ? (
              <CollectionEmptyState
                collection={activeCollection}
                keptCount={collectionKeptCount}
                narrowed={
                  queryActive ||
                  filtersActive ||
                  selectedDay !== null ||
                  quoteFilterIds !== null
                }
                onExit={() => setActiveCollectionId(null)}
                onClearFilters={clearFilters}
              />
            ) : (
              <div className="empty">
                <span className="empty-icon" aria-hidden="true">
                  <SearchIcon />
                </span>
                <h2 className="empty-title">{t("library.empty.noMatches")}</h2>
                <p className="muted">
                  {queryActive ? t("library.empty.noMatchesQuery") : t("library.empty.noMatchesFilters")}
                </p>
                <div className="empty-actions">
                  <button className="btn" onClick={clearFilters}>
                    {t("library.common.clearEverything")}
                  </button>
                </div>
              </div>
            )
          ) : queryActive ? (
            <>
              <div className="results-head">
                <p className="results-kicker">
                  {results.length === 1
                    ? t("library.results.matchOne", { query: deferredQuery.trim() })
                    : t("library.results.matchMany", {
                        count: formatCount(results.length),
                        query: deferredQuery.trim(),
                      })}
                </p>
                <p className="muted small">
                  {t("library.search.searching")}
                  {queryNotes.length > 0 ? t("library.search.querySuffix", { notes: queryNotes.join(" · ") }) : ""}
                  {t("library.search.sortedSuffix", {
                    sort:
                      sort === "relevance"
                        ? t("library.sort.bestMatch")
                        : sort === "seen"
                          ? t("library.sort.recentlySeenOrder")
                          : sort === "author"
                            ? t("library.sort.author")
                            : sort === "oldest"
                              ? t("library.sort.oldest")
                              : t("library.sort.newest"),
                  })}
                </p>
              </div>
              {view === "compact" ? (
                <CompactList
                  posts={visible}
                  parsed={parsed}
                  onOpen={openPost}
                  onAuthor={filterByAuthor}
                  onTag={(value) => setTag(value)}
                  selecting={selecting}
                  selectedIds={selectedIds}
                  onToggleSelect={toggleSelect}
                  timeMode={seenSort ? "seen" : "captured"}
                />
              ) : (
                <div className="results">{visible.map((post) => renderRow(post, true))}</div>
              )}
              {hasMore ? (
                <div className="load-more">
                  <button className="btn" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                    {t("library.results.showMoreMatches")}
                  </button>
                  <span className="muted small">
                    {t("library.common.of", { shown: formatCount(visible.length), total: formatCount(results.length) })}
                  </span>
                </div>
              ) : (
                <p className="stream-foot muted">
                  {results.length === 1
                    ? t("library.results.matchFootOne")
                    : t("library.results.matchFootMany", { count: formatCount(results.length) })}
                </p>
              )}
            </>
          ) : view === "gallery" ? (
            <>
              <Gallery
                groups={groups}
                visibleCount={visibleCount}
                selecting={selecting}
                selectedIds={selectedIds}
                onOpen={openPost}
                onToggleSelect={toggleSelect}
                timeMode={seenSort ? "seen" : "captured"}
              />
              {hasMore ? (
                <div className="load-more">
                  <button className="btn" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                    {t("library.results.loadMore", { count: Math.min(PAGE_SIZE, totalPosts - visibleCount) })}
                  </button>
                </div>
              ) : (
                <p className="stream-foot muted">
                  {t(totalPosts === 1 ? "library.results.postsFootOne" : "library.results.postsFoot", {
                    count: formatCount(totalPosts),
                  })}
                </p>
              )}
            </>
          ) : view === "compact" ? (
            <>
              <CompactList
                posts={visible}
                parsed={parsed}
                onOpen={openPost}
                onAuthor={filterByAuthor}
                onTag={(value) => setTag(value)}
                selecting={selecting}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
                timeMode={seenSort ? "seen" : "captured"}
              />
              {hasMore ? (
                <div className="load-more">
                  <button className="btn" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                    {t("library.results.showMorePosts")}
                  </button>
                  <span className="muted small">
                    {t("library.common.of", {
                      shown: formatCount(Math.min(visibleCount, totalPosts)),
                      total: formatCount(totalPosts),
                    })}
                  </span>
                </div>
              ) : (
                <p className="stream-foot muted">
                  {t(totalPosts === 1 ? "library.results.postsFootOne" : "library.results.postsFoot", {
                    count: formatCount(totalPosts),
                  })}
                </p>
              )}
            </>
          ) : (
            <>
              <Timeline
                groups={timelineGroups}
                parsed={parsed}
                visibleCount={visibleCount}
                onOpen={openPost}
                onAuthor={filterByAuthor}
                onTag={(value) => setTag(value)}
                postAuthors={postAuthors}
                onShowPosts={showProfilePosts}
                selecting={selecting}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
                timeMode={seenSort ? "seen" : "captured"}
              />
              {hasMore ? (
                <div className="load-more">
                  <button className="btn" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                    {t("library.results.showMoreEntries")}
                  </button>
                  <span className="muted small">
                    {t("library.common.of", {
                      shown: formatCount(Math.min(visibleCount, timelineTotal)),
                      total: formatCount(timelineTotal),
                    })}
                  </span>
                </div>
              ) : (
                <p className="stream-foot muted">
                  {timelineVisits.length > 0
                    ? [
                        results.length > 0 ? postCountLabel(results.length) : "",
                        visitPageCountLabel(timelineVisits.length),
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : t(totalPosts === 1 ? "library.results.postsFootOne" : "library.results.postsFoot", {
                        count: formatCount(totalPosts),
                      })}
                </p>
              )}
            </>
          )}
        </div>
      </main>

      {selected && paneDocked ? (
        <div
          className={`pane-resizer${paneResizing ? " is-dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label={t("library.drawer.resize")}
          aria-valuemin={PANE_MIN}
          aria-valuemax={PANE_MAX}
          aria-valuenow={paneWidth}
          tabIndex={0}
          onPointerDown={onPaneResizeStart}
          onPointerMove={onPaneResizeMove}
          onPointerUp={onPaneResizeEnd}
          onPointerCancel={onPaneResizeEnd}
          onKeyDown={onPaneResizeKey}
          onDoubleClick={resetPaneWidth}
        />
      ) : null}

          <FilterPanel
            open={filtersOpen}
            onClose={() => setFiltersOpen(false)}
            facets={facets}
            peopleMode={view === "profiles"}
            peopleProfiles={profiles ?? []}
            platformFilter={platformFilter}
            onTogglePlatform={togglePlatform}
            authorFilter={authorFilter}
            onToggleAuthor={toggleAuthor}
            tag={tag}
            onTag={setTag}
            savedOnly={savedOnly}
            onSavedOnly={setSavedOnly}
            ad={ad}
            onAd={setAd}
            forum={forum}
            onForum={setForum}
            kind={kind}
            onKind={setKind}
            media={media}
            onMedia={setMedia}
            selectedDay={selectedDay}
            onSelectDay={pickDay}
            quotedOnly={quotedOnly}
            onQuotedOnly={setQuotedOnly}
            taggedOnly={taggedOnly}
            onTaggedOnly={setTaggedOnly}
            dateFrom={dateFrom}
            dateTo={dateTo}
            onDateRange={changeDateRange}
            since={since}
            onClearSince={() => setSince(null)}
            onReset={clearFilters}
            activeFilters={activeFilters}
            savedSearches={savedSearches}
            activeSavedSearchId={activeSavedSearchId}
            savedSearchModified={savedSearchModified}
            canSaveSearch={canSaveSearch}
            onApplySavedSearch={applySavedSearch}
            onRenameSavedSearch={(search) => {
              setRenamingSearch(search);
              setSearchDialog("rename");
            }}
            onDeleteSavedSearch={(search) => void removeSavedSearch(search)}
            onSaveCurrentSearch={() => {
              if (canSaveSearch) setSearchDialog("create");
            }}
            resultCount={view === "profiles" ? filteredProfiles.length : results.length}
          />

      {selected ? (
        <>
          <PostExtrasBar
            post={selected}
            collections={collections}
            tagEditorOpen={tagEditorOpen}
            onTagEditorOpen={() => setTagEditorOpen(true)}
            onTagEditorClose={() => setTagEditorOpen(false)}
            onToggleCollection={(collection, member) => void toggleCollectionPosts(collection, [selected.id], member)}
            onCreateCollection={(name) => createCollection(name, "", [selected.id])}
            canReorder={!!activeCollection && activeCollection.postIds.includes(selected.id)}
            onMoveInCollection={(direction) => void moveCollectionPost(selected.id, direction)}
            onChanged={() => void load()}
            onToast={toast}
          />
          <PostDrawer
            post={selected}
            position={{ index: Math.max(0, selectedIndex), total: results.length }}
            onPrevious={
              selectedIndex > 0 ? () => openPost(results[selectedIndex - 1]!) : undefined
            }
            onNext={
              selectedIndex >= 0 && selectedIndex < results.length - 1
                ? () => openPost(results[selectedIndex + 1]!)
                : undefined
            }
            onClose={() => {
              setTagEditorOpen(false);
              closePost();
            }}
            onToggleSave={handleToggleSave}
            onSaveTags={handleSaveTags}
            availableTags={tagChoices}
            onDelete={handleDelete}
            onFilterAuthor={filterByAuthor}
            onToast={toast}
            quotedByCount={quotedByCount}
            onShowQuotedBy={(postId) => {
              const target = (posts ?? []).find((post) => post.id === postId) ?? selected;
              const related = (posts ?? [])
                .filter((post) => post.quoted?.externalId === target.externalId && post.platform === target.platform)
                .map((post) => post.id);
              setQuoteFilterIds(related);
              setActiveSavedSearchId(null);
              setActiveCollectionId(null);
              setRoute("library");
              setSelecting(false);
              setSelectedIds(new Set());
              setTagEditorOpen(false);
              closePost();
              setFocusIndex(-1);
              toast(
                related.length === 0
                  ? t("library.toast.noQuoting")
                  : related.length === 1
                    ? t("library.toast.quotingOne")
                    : t("library.toast.quotingMany", { count: related.length }),
              );
            }}
          />
        </>
      ) : null}

      {replayAt !== null ? (
        <Replay
          posts={results}
          start={replayAt}
          startId={replayStartId}
          order={effectiveSort === "oldest" ? "oldest" : "newest"}
          onClose={() => {
            setReplayAt(null);
            setReplayStartId(null);
          }}
          onToggleSave={(post) => void handleToggleSave(post)}
        />
      ) : null}

      {pickerOpen ? (
        <CollectionPicker
          collections={collections}
          selectedPostIds={Array.from(selectedIds)}
          onToggle={(collection, member) => void toggleCollectionPosts(collection, Array.from(selectedIds), member)}
          onCreate={(name) => createCollection(name, "", Array.from(selectedIds))}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}

      {bulkTagOpen ? (
        <BulkTagDialog
          count={bulkCount}
          availableTags={peopleSelection ? allTagChoices : tagChoices}
          commonTags={bulkCommonTags}
          target={peopleSelection ? "people" : "posts"}
          onApply={applyBulkTags}
          onClose={() => {
            setBulkTagOpen(false);
            if (peopleSelection && !selecting) setSelectedProfileIds(new Set());
          }}
        />
      ) : null}

      {collectionDialog === "create" ? (
        <CollectionCreateDialog
          onClose={() => setCollectionDialog(null)}
          onCreate={async (name, description) => {
            const ok = await createCollection(name, description);
            if (ok) setCollectionDialog(null);
            return ok;
          }}
        />
      ) : null}

      {collectionDialog === "edit" && editingCollection ? (
        <CollectionEditDialog
          collection={editingCollection}
          onClose={() => {
            setCollectionDialog(null);
            setEditingCollection(null);
          }}
          onSave={async (name, description) => {
            const ok = await renameCollection(editingCollection, name, description);
            if (ok) {
              setCollectionDialog(null);
              setEditingCollection(null);
            }
            return ok;
          }}
        />
      ) : null}

      {searchDialog === "create" ? (
        <SavedSearchDialog
          mode="create"
          summary={describeSavedSearch({ text: query.trim(), filters: filtersFromState(filterState) })}
          onClose={() => setSearchDialog(null)}
          onSave={async (name) => {
            const ok = await persistSavedSearch(null, name);
            if (ok) setSearchDialog(null);
            return ok;
          }}
        />
      ) : null}

      {searchDialog === "rename" && renamingSearch ? (
        <SavedSearchDialog
          mode="rename"
          initialName={renamingSearch.name}
          summary={describeSavedSearch(renamingSearch)}
          onClose={() => {
            setSearchDialog(null);
            setRenamingSearch(null);
          }}
          onSave={async (name) => {
            const saved = await saveSavedSearch({ ...renamingSearch, name: name.trim(), updatedAt: Date.now() });
            if (!saved) {
              toast(t("library.savedSearches.limitReached"));
              return false;
            }
            setSavedSearches((current) => [saved, ...current.filter((entry) => entry.id !== saved.id)]);
            toast(t("library.savedSearches.renamed"));
            setSearchDialog(null);
            setRenamingSearch(null);
            return true;
          }}
        />
      ) : null}

      {shortcutsOpen ? <ShortcutsDialog onClose={() => setShortcutsOpen(false)} /> : null}

      {phoneMenuOpen ? (
        <div
          className="phone-menu-layer"
          ref={phoneMenuRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="phone-menu-title"
        >
          <button
            type="button"
            className="phone-menu-scrim"
            tabIndex={-1}
            aria-label={t("library.phone.close")}
            onClick={() => setPhoneMenuOpen(false)}
          />
          <div className="phone-menu-panel" id="phone-menu">
            <header className="phone-menu-head">
              <div>
                <span className="phone-menu-kicker">Aftersee</span>
                <h2 id="phone-menu-title">{t("library.phone.menuTitle")}</h2>
              </div>
              <button
                type="button"
                className="icon-btn phone-menu-close"
                aria-label={t("library.phone.close")}
                onClick={() => setPhoneMenuOpen(false)}
              >
                <CloseIcon />
              </button>
            </header>

            {route === "library" ? (
              <>
                <section className="phone-menu-section" aria-label={t("library.phone.actions")}>
                  <div className="phone-menu-actions">
                    {view !== "profiles" && !selecting && results.length > 0 ? (
                      <button
                        type="button"
                        className="btn btn-primary phone-menu-action"
                        onClick={() => {
                          setPhoneMenuOpen(false);
                          openReplay();
                        }}
                      >
                        <PlayIcon aria-hidden="true" />
                        {t("library.replay.button")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn phone-menu-action"
                      aria-pressed={selecting}
                      onClick={() => {
                        setPhoneMenuOpen(false);
                        if (selecting) exitSelection();
                        else enterSelection();
                      }}
                    >
                      <CheckIcon aria-hidden="true" />
                      {selecting ? t("library.common.done") : t("library.select.select")}
                    </button>
                  </div>
                </section>

                <section className="phone-menu-section">
                  <h3>{t("library.phone.views")}</h3>
                  <div className="phone-menu-views" role="group" aria-label={t("library.view.aria")}>
                    {LAYOUT_OPTIONS.map((option) => {
                      const Icon = option.Icon;
                      const active = option.value === activeLayout;
                      return (
                        <button
                          type="button"
                          key={option.value}
                          className={`phone-menu-view${active ? " is-active" : ""}`}
                          aria-pressed={active}
                          onClick={() => {
                            setPhoneMenuOpen(false);
                            if (view === "profiles") changePeopleLayout(option.value);
                            else changeView(option.value);
                          }}
                        >
                          <Icon aria-hidden="true" />
                          <span>
                            {option.value === "timeline"
                              ? t("library.nav.timeline")
                              : t(option.labelKey)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              </>
            ) : null}

            <div
              className="phone-menu-nav"
              onClick={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (
                  target?.closest(
                    ".nav-item, .side-platform, .side-list-btn, .calendar-day, .side-footer a, .side-footer button",
                  )
                ) {
                  setPhoneMenuOpen(false);
                }
              }}
            >
              <Sidebar {...sidebarProps} />
            </div>
          </div>
        </div>
      ) : null}

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </p>

      {toastNode}
    </div>
  );
}
