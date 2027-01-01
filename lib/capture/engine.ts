import { browser } from "wxt/browser";
import {
  getSettings,
  hasCaptureConsent,
  onSettingsChanged,
  type Settings,
} from "../settings";
import { sendMessage, type AttentionResponse, type CaptureResponse } from "../messaging";
import { makePostId } from "../canonical";
import type { ItemDiscoveryDiagnostic, PlatformAdapter } from "./adapter";
import type { PostDraft } from "../types";
import { DebugHud } from "./ui";
import {
  LOCALE_STORAGE_KEY,
  applyLocale,
  detectLocale,
  initLocale,
  isLocale,
} from "../i18n-core";
import {
  CAPTURE_HEALTH_KEY,
  applyHealthBatch,
  discoverySummary,
  fieldsFromDraft,
  normalizeHealthMap,
  type CaptureFields,
  type CaptureHealthMap,
  type CaptureSelfTest,
} from "./health";
import {
  coverageFromCandidates,
  FIELD_COVERAGE_MAX_ITEMS,
  type CoverageCandidate,
} from "./coverage";
import { STANDALONE_MORE_SUFFIX_RE } from "../ui-vocab";

export interface StartOptions {
  /** Hook into WXT's content-script lifecycle. */
  onInvalidated?: (callback: () => void) => void;
}

interface Tracked {
  visibleSince: number | null;
  /** Is the card inside the qualifying part of the viewport right now? */
  intersecting: boolean;
  dwellTimer: ReturnType<typeof setTimeout> | null;
  lastSignature: string;
  /** First sighting happened before the caption rendered. */
  needsText: boolean;
  textRetries: number;
  /** Composite id once the card has been extracted, used for reading time. */
  postId: string | null;
  /** The last extracted draft, for adapters that remember click navigation. */
  lastDraft: PostDraft | null;
  /** A click on this card may be opening it; keep its navigation hint fresh. */
  activated: boolean;
  /** Bounded retries after a card transiently failed to extract (e.g. a
   * recycled Shorts player whose heading lagged its permalink). */
  extractRetries: number;
  /** Visible foreground time not yet flushed to the background worker. */
  viewAccumMs: number;
  /** One view counted per page session, not per flush. */
  viewCounted: boolean;
  /**
   * The current visibility episode has passed the dwell threshold. While a
   * qualified card stays on screen the same sighting is refreshed, so a long
   * read followed by a glance away can never look like a separate encounter.
   */
  sighted: boolean;
}

interface PendingView {
  ms: number;
  views: number;
  /** Latest dwell-qualified observation time carried by this flush. */
  seenAt?: number;
}

const BATCH_SIZE = 24;
const FLUSH_DELAY_MS = 1_200;
const SWEEP_INTERVAL_MS = 4_000;
const ADDED_SCAN_DELAY_MS = 150;
const VIEW_FLUSH_INTERVAL_MS = 12_000;
/** Recovery cadence for the authoritative foreground signal (pushes are prompt). */
const ATTENTION_POLL_MS = 15_000;
/** Time for X's "Show more" click to render the full text before re-reading. */
export const TRUNCATION_RETRY_DELAY_MS = 800;
const TRUNCATION_RETRY_ATTEMPTS = 2;
/**
 * Snapshot-only retry backoff after the initial attempt fails (null / no
 * enrichment change). Three retries → four attempts total; the delay starts
 * once the previous attempt has settled.
 */
export const SNAPSHOT_RETRY_DELAYS_MS = [1_500, 3_000, 5_000] as const;
/** Backoff for a still-visible card whose extraction was transiently empty. */
export const EXTRACTION_RETRY_DELAYS_MS = [250, 500, 750, 1_000, 1_500, 2_000] as const;

/**
 * A truncated tweet is not "short": it can be 280 characters ending in "…",
 * and X may leave a literal "Show more" marker in the text if extraction raced
 * the button. Retry such drafts even when the text-length heuristic would not.
 */
export function looksTruncatedText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (STANDALONE_MORE_SUFFIX_RE.test(trimmed)) return true;
  return /(?:…|\.{3})$/.test(trimmed);
}

function draftSignature(draft: PostDraft): string {
  return [
    draft.author.name,
    draft.text.length,
    draft.media.length,
    draft.url ?? "",
    draft.kind,
    draft.quoted?.text.length ?? 0,
    draft.quoted?.innerDepth ?? 0,
    draft.replyToPost?.text.length ?? 0,
  ].join("|");
}

/**
 * Fields a late `adapter.enrich` pass may fill in after the first dwell read:
 * stats (the YouTube comment header renders seconds later), the description,
 * the exact duration and so on. They are deliberately NOT part of
 * `draftSignature` — that signature drives re-dwell dedupe and must only react
 * to text/media changes. This second projection lets `enrichDraft` accept an
 * otherwise-identical draft that adds new facts, without re-queueing when
 * nothing new arrived.
 */
function enrichmentSignature(draft: PostDraft): string {
  return JSON.stringify([
    draft.stats ?? null,
    draft.description ?? null,
    draft.durationSec ?? null,
    draft.lang ?? null,
    draft.author,
    draft.media,
    draft.postedAt ?? null,
    draft.postedLabel ?? null,
    draft.quoted ?? null,
    draft.replyToPost ?? null,
    draft.outboundUrl ?? null,
    draft.edited ?? null,
    draft.translatedFrom ?? null,
    draft.sourceText ?? null,
    draft.topics ?? null,
    draft.source ?? null,
    draft.audio ?? null,
    draft.coauthors ?? null,
    draft.audience ?? null,
    draft.location ?? null,
    draft.linkPreview ?? null,
    draft.subtype ?? null,
    draft.pollOptions ?? null,
    draft.articleTitle ?? null,
    draft.flair ?? null,
    draft.nsfw ?? null,
    draft.spoiler ?? null,
    draft.paywalled ?? null,
    draft.replyTo ?? null,
    draft.replyToId ?? null,
    draft.isAd ?? null,
    draft.isForum ?? null,
    draft.hasMedia ?? null,
    draft.adSignals ?? null,
  ]);
}

// DMs, notifications and settings are never part of the archive. The host
// permission would technically allow reading them, so this is enforced here.
const BLOCKED_PATHS =
  /\/(messages|direct|notifications|marketplace|settings|ads|business|help|legal|policies|login|checkpoint|recover)(\/|$)/i;

/**
 * Ambient capture loop.
 *
 * A card counts as "seen" when at least half of it stayed in the viewport for
 * `dwellMs`. Extraction is deliberately lazy: the DOM is read once per dwell,
 * then batched so the background worker gets one message per ~20 posts.
 */
export function startCapture(adapter: PlatformAdapter, options: StartOptions = {}): () => void {
  let settings: Settings | null = null;
  let stopped = false;
  let enabled = false;
  /**
   * Mirror of the background's "active tab of a focused window" answer. Starts
   * permissively for standalone document contexts; the first real answer
   * replaces it before the observers start.
   */
  let attended = document.visibilityState === "visible";
  let attentionSynced = false;

  const tracked = new WeakMap<Element, Tracked>();
  const observed = new Set<HTMLElement>();
  const pendingRoots = new Set<HTMLElement>();
  let addedTimer: ReturnType<typeof setTimeout> | null = null;
  let flushAttempts = 0;
  let flushing = false;
  const queue = new Map<string, PostDraft>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  let viewTimer: ReturnType<typeof setInterval> | null = null;
  let attentionTimer: ReturnType<typeof setInterval> | null = null;
  let captureEpoch = 0;
  const snapshotRetryTimers = new Set<ReturnType<typeof setTimeout>>();
  const viewPending = new Map<string, PendingView>();

  let captured = 0;
  let skipped = 0;
  let lastError: string | null = null;

  const hud = new DebugHud();
  let unsubscribeSettings: (() => void) | null = null;

  // Capture health: one small per-platform record in chrome.storage.local so
  // the popup can answer "is the net still casting?". Writes are debounced and
  // merged — a storage round-trip per batch of posts, never one per post.
  let healthCache: CaptureHealthMap | null = null;
  let healthPending: {
    kept: number;
    fields: CaptureFields | null;
    error: string | null | undefined;
    discovery?: ItemDiscoveryDiagnostic;
  } = { kept: 0, fields: null, error: undefined, discovery: undefined };
  let healthTimer: ReturnType<typeof setTimeout> | null = null;
  /** Last discovery result seen by a self-test (or the debug inspector mount). */
  let lastDiscovery: ItemDiscoveryDiagnostic | undefined;

  const intersection = new IntersectionObserver(handleIntersections, {
    // A card taller than the viewport can never reach a 0.5 ratio, so the
    // callback must also fire at lower ratios; `handleIntersections` uses the
    // visible pixel height as an alternative signal.
    //
    // Cards at the page bottom that are only 64–78% visible can be lost when
    // a `-10%` bottom margin shrinks the root, so a tall card
    // touching the bottom edge reported a smaller intersection ratio/height
    // than it really had on screen. Use the real viewport as the root so a
    // card that is ≥50% visible (or ≥60vh tall on screen) always reports that
    // state and is observed; the extra 0.4/0.6 steps give tall cards more
    // chances to cross the visibility rule while scrolling.
    threshold: [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 1],
    rootMargin: "0px",
  });

  // Read the map directly instead of importing a settings helper: several
  // existing test doubles mock `../settings` with only the historical exports,
  // and older stored settings have no map at all (missing means on).
  function surfaceAllowed(
    current: Settings | null,
    platform: PostDraft["platform"],
    surface: PostDraft["context"]["surface"],
  ): boolean {
    return current?.surfaces?.[platform]?.[surface] !== false;
  }

  function pageSurfaceAllowed(): boolean {
    if (!settings) return false;
    try {
      return surfaceAllowed(settings, adapter.platform, adapter.surface(new URL(location.href)));
    } catch {
      // A page whose context cannot be named keeps the old (pre-switch)
      // behaviour: only explicitly switched-off contexts are skipped.
      return true;
    }
  }

  function routeAllowed(): boolean {
    try {
      if (BLOCKED_PATHS.test(new URL(location.href).pathname)) return false;
    } catch {
      return false;
    }
    return pageSurfaceAllowed();
  }

  function queueAdded(node: HTMLElement): void {
    pendingRoots.add(node);
    if (pendingRoots.size > 200) pendingRoots.clear();
    if (addedTimer) return;
    addedTimer = setTimeout(() => {
      addedTimer = null;
      if (!enabled || stopped) return;
      const batch = Array.from(pendingRoots);
      pendingRoots.clear();
      for (const root of batch) scan(root);
      scheduleSweep();
    }, ADDED_SCAN_DELAY_MS);
  }

  const mutations = new MutationObserver((records) => {
    if (
      !enabled ||
      !attended ||
      document.visibilityState === "hidden" ||
      !routeAllowed()
    ) {
      return;
    }
    for (const record of records) {
      if (record.type !== "childList" || record.addedNodes.length === 0) continue;
      for (const node of Array.from(record.addedNodes)) {
        if (node instanceof HTMLElement) queueAdded(node);
      }
    }
  });

  function scan(root: ParentNode): void {
    if (stopped || !enabled || !attended || !routeAllowed()) return;
    if (document.visibilityState === "hidden") return;
    try {
      if (root instanceof HTMLElement && adapter.isItem(root)) track(root);
      for (const item of adapter.findItems(root)) track(item);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      hud.setError(lastError);
      recordHealthError(lastError);
    }
  }

  function track(element: HTMLElement): void {
    if (!element.isConnected) return;
    if (!tracked.has(element)) {
      tracked.set(element, {
        visibleSince: null,
        intersecting: false,
        dwellTimer: null,
        extractRetries: 0,
        lastSignature: "",
        needsText: false,
        textRetries: 0,
        postId: null,
        lastDraft: null,
        activated: false,
        viewAccumMs: 0,
        viewCounted: false,
        sighted: false,
      });
      observed.add(element);
      intersection.observe(element);
    }
  }

  function onDocumentClick(event: MouseEvent): void {
    if (!enabled || stopped || !adapter.onItemClick) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    for (let node: Element | null = target; node; node = node.parentElement) {
      const state = tracked.get(node);
      if (!state) continue;
      let handled = false;
      if (state.lastDraft) {
        try {
          handled = adapter.onItemClick(target, state.lastDraft) === true;
        } catch {
          // A navigation hint is best-effort and must never break the page.
        }
      }
      state.activated = handled;
      break;
    }
  }

  function scheduleSweep(): void {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan(document);
    }, 350);
  }

  /** Move currently-visible time into the accumulator. */
  function accrueVisible(state: Tracked): void {
    if (state.visibleSince === null) return;
    const now = performance.now();
    if (now > state.visibleSince) state.viewAccumMs += now - state.visibleSince;
    state.visibleSince = now;
  }

  function harvestView(state: Tracked): void {
    if (!state.postId) return;
    if (state.viewAccumMs <= 0 && !state.sighted) return;
    const entry = viewPending.get(state.postId) ?? { ms: 0, views: 0 };
    entry.ms += state.viewAccumMs;
    if (!state.viewCounted) {
      entry.views += 1;
      state.viewCounted = true;
    }
    // Observation time travels with the existing 12-second view flush: no
    // extra message, no extra read-write round trip. Keeping it fresh while
    // the card remains qualified means `lastSeenAt` is the last time it was
    // on screen, not the first time this visit.
    if (state.sighted) entry.seenAt = Date.now();
    state.viewAccumMs = 0;
    viewPending.set(state.postId, entry);
  }

  async function flushViews(): Promise<void> {
    if (viewPending.size === 0) return;
    const items = Array.from(viewPending.entries())
      .slice(0, 200)
      .map(([id, value]) => ({
        id,
        ms: Math.round(value.ms),
        views: value.views,
        ...(value.seenAt !== undefined ? { seenAt: value.seenAt } : {}),
      }));
    for (const item of items) viewPending.delete(item.id);
    const response = await sendMessage<{ written: number }>({ type: "capture/views", items });
    if (!response) {
      for (const item of items) {
        const entry = viewPending.get(item.id) ?? { ms: 0, views: 0 };
        entry.ms += item.ms;
        entry.views += item.views;
        if (item.seenAt !== undefined) entry.seenAt = Math.max(entry.seenAt ?? 0, item.seenAt);
        viewPending.set(item.id, entry);
      }
    }
  }

  async function readHealth(): Promise<CaptureHealthMap> {
    try {
      const stored = await browser.storage.local.get(CAPTURE_HEALTH_KEY);
      return normalizeHealthMap(stored?.[CAPTURE_HEALTH_KEY]);
    } catch {
      return healthCache ?? {};
    }
  }

  function hydrateHealth(): void {
    void readHealth().then((map) => {
      healthCache = map;
    });
  }

  function recordHealth(kept: number, fields: CaptureFields | null, error?: string | null): void {
    healthPending.kept += kept;
    if (fields) healthPending.fields = fields;
    if (error !== undefined) healthPending.error = error;
    scheduleHealthFlush();
  }

  function recordHealthError(message: string): void {
    recordHealth(0, null, message);
  }

  /**
   * Self-test-only: remember how item discovery reached its cards. It rides
   * the same debounced health batch as capture counts; `coverage:true` mode
   * must never be used on the normal scan path.
   */
  function recordDiscoveryHealth(discovery: ItemDiscoveryDiagnostic): void {
    healthPending.discovery = discovery;
    lastDiscovery = discovery;
    scheduleHealthFlush();
    // A self-test is read-only on the page, but it is a report: surface it in
    // an already-open inspector without waiting for the next capture event.
    hud.update({
      captured,
      skipped,
      queued: queue.size,
      error: lastError,
      items: trackedCount(),
      discovery: discoverySummary(discovery),
    });
  }

  function scheduleHealthFlush(): void {
    if (healthTimer) return;
    healthTimer = setTimeout(() => void flushHealth(), 800);
  }

  async function flushHealth(): Promise<void> {
    if (healthTimer) {
      clearTimeout(healthTimer);
      healthTimer = null;
    }
    const pending = healthPending;
    if (pending.kept === 0 && pending.error === undefined && pending.discovery === undefined) return;
    healthPending = { kept: 0, fields: null, error: undefined, discovery: undefined };
    try {
      const map = await readHealth();
      map[adapter.platform] = applyHealthBatch(map[adapter.platform], pending, Date.now());
      await browser.storage.local.set({ [CAPTURE_HEALTH_KEY]: map });
      healthCache = map;
    } catch {
      // Storage full or context invalidated: fold the batch back so a later
      // flush does not silently lose the day's count.
      healthPending.kept += pending.kept;
      if (pending.fields) healthPending.fields = pending.fields;
      if (pending.error !== undefined) healthPending.error = pending.error;
      if (pending.discovery !== undefined) healthPending.discovery = pending.discovery;
    }
  }

  /**
   * Stop every foreground clock at once (tab switched away, window blurred or
   * minimized). Accrued reading time and one final observation are flushed at
   * the moment of leaving; nothing advances while the tab is unattended.
   */
  function pauseForAttention(): void {
    for (const element of observed) {
      const state = tracked.get(element);
      if (!state) continue;
      accrueVisible(state);
      state.visibleSince = null;
      if (state.dwellTimer) {
        clearTimeout(state.dwellTimer);
        state.dwellTimer = null;
      }
      harvestView(state);
      state.sighted = false;
    }
    void flushViews();
  }

  function applyAttention(next: boolean): void {
    if (stopped || attended === next) return;
    const wasAttended = attended;
    attended = next;
    if (!enabled) return;
    if (!attended) {
      pauseForAttention();
      return;
    }
    if (!wasAttended && document.visibilityState === "visible") {
      // Cards mounted while away were deliberately not tracked. Discover them
      // now, then resume ones the observer already knows are on screen.
      scan(document);
      const dwell = settings?.dwellMs ?? 600;
      for (const element of observed) {
        if (!element.isConnected) continue;
        const state = tracked.get(element);
        if (!state || !state.intersecting) continue;
        noteVisible(element, state, dwell);
      }
    }
  }

  /**
   * Ask the background whether our tab is the active tab of a focused window.
   * `document.visibilityState` alone stays "visible" for background tabs in an
   * unfocused Chrome window, which used to refresh `lastSeenAt` indefinitely.
   */
  async function syncAttention(initial = false): Promise<void> {
    const response = await sendMessage<AttentionResponse>({ type: "capture/attention" });
    if (stopped) return;
    if (response && typeof (response as { attended?: unknown }).attended === "boolean") {
      attentionSynced = true;
      applyAttention(response.attended);
      return;
    }
    // No attention-aware background (older worker, or a unit-test double):
    // keep the historical visibility fallback rather than pausing capture.
    if (initial && !attentionSynced) {
      attentionSynced = true;
      applyAttention(document.visibilityState === "visible");
    }
  }

  function handleIntersections(entries: IntersectionObserverEntry[]): void {
    if (!enabled || stopped) return;
    const dwell = settings?.dwellMs ?? 600;

    for (const entry of entries) {
      const element = entry.target as HTMLElement;
      const state = tracked.get(element);
      if (!state) continue;

      const visible =
        entry.isIntersecting &&
        (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= window.innerHeight * 0.6);
      state.intersecting = visible;
      if (visible) {
        // Remember the geometry while unattended so returning to the tab
        // resumes cards already on screen, but never run a clock without the
        // reader actually looking at this tab.
        if (attended && document.visibilityState === "visible") {
          noteVisible(element, state, dwell);
        }
        continue;
      }

      if (state.dwellTimer) {
        clearTimeout(state.dwellTimer);
        state.dwellTimer = null;
      }
      if (state.visibleSince !== null) {
        const seenFor = performance.now() - state.visibleSince;
        accrueVisible(state);
        state.visibleSince = null;
        if (seenFor >= dwell) capture(element, "exit");
      }
      harvestView(state);
      state.sighted = false;
    }
  }

  /**
   * The card is in the qualifying viewport band and the document is visible:
   * start (or resume) its view clock and, on first sighting, its dwell timer.
   * Comment replies (X's status page) are captured as soon as they are on
   * screen: waiting for the dwell would silently keep only the few replies
   * the reader paused on, and drop the rest of the thread they just read.
   */
  function noteVisible(element: HTMLElement, state: Tracked, dwell: number): void {
    if (!attended || document.visibilityState !== "visible") return;
    if (state.visibleSince === null) {
      state.extractRetries = 0;
      state.visibleSince = performance.now();
    }
    if (state.dwellTimer) return;
    let wait = dwell;
    if (typeof adapter.isReply === "function") {
      try {
        if (adapter.isReply(element)) wait = 0;
      } catch {
        wait = dwell;
      }
    }
    state.dwellTimer = setTimeout(() => {
      state.dwellTimer = null;
      if (!attended || document.visibilityState !== "visible") return;
      accrueVisible(state);
      capture(element, "dwell");
      // Dwell is what turns a glance into a sighting. This also covers a
      // same-signature re-dwell, where capture() deliberately skips the
      // write: the next view flush still records the observation.
      state.sighted = true;
      // The card is still on screen: keep measuring from now so "read 1s"
      // reflects the dwell that already elapsed plus the time the reader
      // stays, not just the first timeout.
      state.visibleSince = performance.now();
    }, wait);
  }

  function capture(element: HTMLElement, reason: "dwell" | "exit" | "manual"): void {
    if (!enabled || stopped || !element.isConnected || !routeAllowed()) return;
    // Only an explicit user selection may capture while this tab is not the
    // attended one. Dwell/exit work must never come from a background tab.
    if (reason !== "manual" && (!attended || document.visibilityState !== "visible")) return;

    // X shows a "Show more" button inside the tweet text of a long post. Ask
    // the adapter to expand it before reading; adapters without the hook are
    // unaffected. A failing click must never cost us the draft.
    let prepared = false;
    if (typeof adapter.prepare === "function") {
      try {
        prepared = adapter.prepare(element) === true;
      } catch {
        prepared = false;
      }
    }

    try {
      const draft = adapter.extract(element);
      if (!draft) {
        skipped += 1;
        const retryState = tracked.get(element);
        if (
          retryState &&
          reason === "dwell" &&
          retryState.intersecting &&
          attended &&
          document.visibilityState === "visible" &&
          routeAllowed() &&
          retryState.extractRetries < EXTRACTION_RETRY_DELAYS_MS.length
        ) {
          const delay = EXTRACTION_RETRY_DELAYS_MS[retryState.extractRetries]!;
          retryState.extractRetries += 1;
          retryState.dwellTimer = setTimeout(() => {
            retryState.dwellTimer = null;
            if (
              !enabled ||
              stopped ||
              !attended ||
              document.visibilityState !== "visible" ||
              !element.isConnected ||
              !retryState.intersecting ||
              !routeAllowed()
            ) {
              return;
            }
            accrueVisible(retryState);
            capture(element, "dwell");
            retryState.sighted = true;
            retryState.visibleSince = performance.now();
          }, delay);
        }
        return;
      }

      const signature = draftSignature(draft);
      const state = tracked.get(element);
      if (state) {
        state.extractRetries = 0;
        if (state.lastSignature === signature) {
          // The button may have appeared after the truncated first capture;
          // the stored signature is unchanged until the click re-renders.
          if (prepared) scheduleTruncationRetry(element, draft, state);
          return;
        }
        state.lastSignature = signature;
      }
      if (draft.idQuality === "canonical") {
        // The detail capture has consumed the navigation hint (or there was
        // none); a later re-read of the clicked feed card must not set a stale
        // new hint for a post already reconciled.
        observed.forEach((otherElement) => {
          const other = tracked.get(otherElement);
          if (other) other.activated = false;
        });
      } else if (state?.activated && typeof adapter.onItemActivated === "function") {
        try {
          adapter.onItemActivated(draft);
        } catch {
          // Navigation hints are best-effort.
        }
      }

      if (!enqueue(draft)) return;
      if (state) state.lastDraft = draft;
      captured += 1;
      if (typeof adapter.enrich === "function" || typeof adapter.snapshot === "function") {
        enrichDraft(element, draft);
      }
      if (state) {
        state.postId = makePostId(draft.platform, draft.externalId);
        state.needsText = draft.text.trim().length === 0;
        state.textRetries = state.needsText ? 3 : 0;
      }
      hud.update({
        captured,
        skipped,
        queued: queue.size,
        error: lastError,
        items: trackedCount(),
        discovery: discoverySummary(lastDiscovery),
      });

      // Long tweets: re-read once (or twice for nested expanders) after the
      // click had time to render, and upsert the longer text. This covers both
      // an adapter that actually clicked and an un-clicked draft whose text
      // still carries the truncation marker (e.g. a site without prepare()).
      if (prepared || looksTruncatedText(draft.text)) {
        scheduleTruncationRetry(element, draft, state);
      } else if (draft.text.trim().length < 8) {
        // Feeds often stream the caption after the media. Re-check once for a
        // text-poor draft so a media-only first sighting is completed in place.
        setTimeout(() => {
          if (!enabled || stopped || !element.isConnected || !routeAllowed()) return;
          try {
            const retry = adapter.extract(element);
            if (retry && retry.text.length > draft.text.length) {
              enqueue(retry);
              if (state) state.needsText = false;
            }
          } catch {
            // A failed retry is not worth surfacing; the first draft is stored.
          }
        }, 1_500);
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      hud.setError(lastError);
      recordHealthError(lastError);
    }
  }

  /**
   * Slow path after enqueue: adapters may fetch a same-origin page for more
   * fields (IG Explore tiles have no caption in the DOM). A changed draft is
   * queued again and upserted as an enrichment. Never blocks capture.
   */
  const enriching = new WeakSet<HTMLElement>();
  /** Enrichment passes in flight, surfaced by the self-test so a caller can
   *  wait for a tile's author/caption/poster before judging the archive. */
  let pendingEnrichment = 0;
  /**
   * One enrichment pass per element. A page can keep re-rendering a count
   * while the card stays on screen; without this bound each later capture
   * would queue yet another stats-only draft for the same post.
   */
  const enrichedOnce = new WeakSet<HTMLElement>();
  function enrichDraft(element: HTMLElement, draft: PostDraft): void {
    const run = adapter.enrich;
    const runSnapshot = adapter.snapshot;
    if (!run && !runSnapshot) return;
    if (enriching.has(element) || enrichedOnce.has(element)) return;
    enriching.add(element);
    enrichedOnce.add(element);
    pendingEnrichment += 1;
    const epoch = captureEpoch;
    void Promise.resolve()
      .then(async () => {
        let current = draft;
        if (run) {
          const better = await run.call(adapter, draft, element);
          if (better && !stopped && enabled && epoch === captureEpoch) {
            // Enrichment is same-post only: a page change that turned the
            // element into another video/note must never overwrite this record.
            if (better.platform === draft.platform && better.externalId === draft.externalId) {
              if (
                draftSignature(better) !== draftSignature(draft) ||
                enrichmentSignature(better) !== enrichmentSignature(draft)
              ) {
                enqueue(better, { enrichment: true });
              }
              current = better;
            }
          }
        }
        if (!runSnapshot || stopped || !enabled || epoch !== captureEpoch) return;
        await attemptSnapshot(element, current, draft, 0, epoch);
      })
      .catch(() => {
        /* enrichment/snapshot is best effort; the original draft is already queued */
      })
      .finally(() => {
        enriching.delete(element);
        pendingEnrichment -= 1;
      });
  }

  /**
   * Snapshot-only pass with bounded retries. `attempt` counts the initial call
   * as 0; after a null/unchanged result we schedule the next attempt using
   * SNAPSHOT_RETRY_DELAYS_MS, for at most 4 total calls. Every attempt
   * re-validates the engine state, the element, the hook and the post
   * identity; a changed enrichmentSignature is enqueued once and ends the
   * chain. Enrichment itself stays one-shot (enrichedOnce).
   */
  async function attemptSnapshot(
    element: HTMLElement,
    base: PostDraft,
    identity: Pick<PostDraft, "platform" | "externalId">,
    attempt: number,
    epoch: number,
  ): Promise<void> {
    if (stopped || !enabled || epoch !== captureEpoch || !element.isConnected) return;
    if (typeof adapter.snapshot !== "function" || !routeAllowed()) return;
    // A feed can recycle a card element into a different post in place.
    // Before any retry, make sure the card still extracts as the same post.
    if (attempt > 0) {
      try {
        const fresh = adapter.extract(element);
        if (!fresh || fresh.platform !== identity.platform || fresh.externalId !== identity.externalId) return;
      } catch {
        return;
      }
    }
    let next: PostDraft | null = null;
    try {
      next = await adapter.snapshot.call(adapter, element, base);
    } catch {
      next = null;
    }
    if (stopped || !enabled || epoch !== captureEpoch || !element.isConnected) return;
    if (next) {
      if (next.platform !== identity.platform || next.externalId !== identity.externalId) return;
      if (
        draftSignature(next) !== draftSignature(base) ||
        enrichmentSignature(next) !== enrichmentSignature(base)
      ) {
        enqueue(next, { enrichment: true });
        return;
      }
    }
    const delay = SNAPSHOT_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    const timer = setTimeout(() => {
      snapshotRetryTimers.delete(timer);
      void attemptSnapshot(element, base, identity, attempt + 1, epoch);
    }, delay);
    snapshotRetryTimers.add(timer);
  }

  function scheduleTruncationRetry(
    element: HTMLElement,
    draft: PostDraft,
    state: Tracked | undefined,
    attempt = 0,
  ): void {
    setTimeout(() => {
      if (!enabled || stopped || !element.isConnected || !routeAllowed()) return;
      try {
        const retry = adapter.extract(element);
        if (!retry) return;
        const signature = draftSignature(retry);
        const changed = signature !== draftSignature(draft);
        const longer = retry.text.length > draft.text.length;
        const quotedLonger = (retry.quoted?.text.length ?? 0) > (draft.quoted?.text.length ?? 0);
        const replyToLonger =
          (retry.replyToPost?.text.length ?? 0) > (draft.replyToPost?.text.length ?? 0);
        const improved =
          longer ||
          quotedLonger ||
          replyToLonger ||
          retry.media.length !== draft.media.length ||
          retry.kind !== draft.kind ||
          (retry.quoted?.innerDepth ?? 0) > (draft.quoted?.innerDepth ?? 0) ||
          (retry.replyToPost?.media.length ?? 0) > (draft.replyToPost?.media.length ?? 0);
        if (changed && improved) {
          enqueue(retry);
          captured += 1;
          if (state) {
            state.lastSignature = signature;
            state.needsText = retry.text.trim().length === 0;
            state.textRetries = state.needsText ? 3 : 0;
          }
          hud.update({
            captured,
            skipped,
            queued: queue.size,
            error: lastError,
            items: trackedCount(),
            discovery: discoverySummary(lastDiscovery),
          });
          if (attempt + 1 < TRUNCATION_RETRY_ATTEMPTS && looksTruncatedText(retry.text)) {
            scheduleTruncationRetry(element, retry, state, attempt + 1);
          }
          return;
        }
        if (attempt + 1 < TRUNCATION_RETRY_ATTEMPTS) {
          // The click may still be rendering (or the text was genuinely
          // ellipsis-ending); one more quiet re-read keeps this bounded.
          scheduleTruncationRetry(element, draft, state, attempt + 1);
        }
      } catch {
        // A failed retry is not worth surfacing; the first draft is stored.
      }
    }, TRUNCATION_RETRY_DELAY_MS);
  }

  function trackedCount(): number {
    // WeakMap has no size; the HUD only needs a rough signal.
    return document.querySelectorAll("article, [role='article']").length;
  }

  function enqueue(draft: PostDraft, options: { enrichment?: boolean } = {}): boolean {
    // Page contexts can be switched off, and a retry/enrichment can arrive
    // after the setting changed. The scan gate is not enough: every path into
    // the queue passes through here, so this is the final word.
    if (!settings || !surfaceAllowed(settings, draft.platform, draft.context.surface)) return false;
    // Every record needs a way back to where it was seen, even when the card
    // itself has no permalink (derived ids on feed-only surfaces).
    if (!draft.context.sourceUrl) {
      draft.context = { ...draft.context, sourceUrl: location.href };
    }
    const id = makePostId(draft.platform, draft.externalId);
    const existing = queue.get(id);
    // Keep the richest version of a post seen twice in one batch.
    if (
      !existing ||
      options.enrichment === true ||
      draft.text.length > existing.text.length ||
      draft.media.length > existing.media.length ||
      (draft.quoted?.text.length ?? 0) > (existing.quoted?.text.length ?? 0) ||
      (draft.quoted?.innerDepth ?? 0) > (existing.quoted?.innerDepth ?? 0) ||
      (draft.replyToPost?.text.length ?? 0) > (existing.replyToPost?.text.length ?? 0) ||
      (draft.replyToPost?.media.length ?? 0) > (existing.replyToPost?.media.length ?? 0)
    ) {
      // A navigation hint is claimed by the first accepted detail draft. A
      // later, richer re-read of the same canonical id must not drop it when
      // it replaces that queue entry.
      queue.set(
        id,
        existing?.openedFrom && !draft.openedFrom
          ? { ...draft, openedFrom: existing.openedFrom }
          : draft,
      );
    }
    const queued = queue.get(id);
    if (queued && typeof adapter.onDraftQueued === "function") {
      try {
        adapter.onDraftQueued(queued);
      } catch {
        // Navigation hints are best-effort and must never break capture.
      }
    }
    if (queue.size >= BATCH_SIZE) {
      // Dwell timers for a screenful of rows all fire in the same tick. Only
      // the first may start a send: a second flush while the head batch is
      // still in flight would re-send those same 24 rows and drop the tail.
      if (!flushing) void flush();
      return true;
    }
    if (!flushTimer && !flushing) flushTimer = setTimeout(() => void flush(), FLUSH_DELAY_MS);
    return true;
  }

  async function flush(): Promise<void> {
    if (flushing) return;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (queue.size === 0) return;

    flushing = true;
    try {
      // Keep draining while rows arrive during the round-trip: anything over
      // the leading 24 used to sit in the queue with no timer left.
      while (queue.size > 0) {
        const batch = Array.from(queue.entries()).slice(0, BATCH_SIZE);
        const response = await sendMessage<CaptureResponse>({
          type: "capture/batch",
          items: batch.map(([, draft]) => draft),
        });

        if (!response) {
          // Keep the drafts and retry a couple of times; a service-worker wakeup
          // or a reload can make the first send fail transiently.
          flushAttempts += 1;
          if (flushAttempts <= 2 && !flushTimer) {
            flushTimer = setTimeout(() => void flush(), 2_000 * flushAttempts);
          }
          return;
        }

        flushAttempts = 0;
        for (const [id, draft] of batch) {
          if (queue.get(id) === draft) queue.delete(id);
        }

        const stored = response.created + response.updated;
        if (stored > 0) {
          // Health is a count of what the archive holds, not of writes: an
          // updated post is the same post and must not inflate "kept today".
          recordHealth(response.created, fieldsFromDraft(batch[0][1]), null);
        }

        hud.update({
          captured,
          skipped: skipped + (response.skipped ?? 0),
          queued: queue.size,
          error: lastError,
          items: trackedCount(),
          stored,
          discovery: discoverySummary(lastDiscovery),
        });
      }
    } finally {
      flushing = false;
    }
  }

  function startObservers(): void {
    if (stopped) return;
    if (!document.body) {
      setTimeout(startObservers, 500);
      return;
    }
    mutations.observe(document.body, { childList: true, subtree: true });
    scan(document);
    scheduleSweep();
    if (sweepTimer) clearInterval(sweepTimer);
    viewTimer = setInterval(() => {
      if (!attended || document.visibilityState !== "visible") return;
      for (const element of observed) {
        const state = tracked.get(element);
        if (!state) continue;
        accrueVisible(state);
        harvestView(state);
      }
      void flushViews();
    }, VIEW_FLUSH_INTERVAL_MS);
    if (attentionTimer) clearInterval(attentionTimer);
    attentionTimer = setInterval(() => void syncAttention(), ATTENTION_POLL_MS);
    document.addEventListener("visibilitychange", onEngineVisibility);
    document.addEventListener("click", onDocumentClick, true);
    window.addEventListener("pagehide", onEnginePageHide);
    sweepTimer = setInterval(() => {
      if (!attended || document.visibilityState !== "visible") return;
      for (const element of observed) {
        if (!element.isConnected) {
          intersection.unobserve(element);
          observed.delete(element);
          continue;
        }
        // The card persisted but its caption arrived late (media-first feeds).
        const state = tracked.get(element);
        if (state?.needsText && state.textRetries > 0) {
          state.textRetries -= 1;
          try {
            const retry = adapter.extract(element);
            if (retry && retry.text.trim()) {
              enqueue(retry);
              state.needsText = false;
            } else if (state.textRetries === 0) {
              state.needsText = false;
            }
          } catch {
            // Keep the remaining retries for the next sweep.
          }
        }
      }
      scan(document);
    }, SWEEP_INTERVAL_MS);
  }

  function stopObservers(): void {
    captureEpoch += 1;
    mutations.disconnect();
    intersection.disconnect();
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (addedTimer) {
      clearTimeout(addedTimer);
      addedTimer = null;
    }
    if (viewTimer) {
      clearInterval(viewTimer);
      viewTimer = null;
    }
    if (attentionTimer) {
      clearInterval(attentionTimer);
      attentionTimer = null;
    }
    for (const timer of snapshotRetryTimers) clearTimeout(timer);
    snapshotRetryTimers.clear();
    document.removeEventListener("visibilitychange", onEngineVisibility);
    document.removeEventListener("click", onDocumentClick, true);
    window.removeEventListener("pagehide", onEnginePageHide);
    pendingRoots.clear();
    queue.clear();
    viewPending.clear();
  }

  function onEngineVisibility(): void {
    if (document.visibilityState !== "visible") {
      for (const element of observed) {
        const state = tracked.get(element);
        if (!state) continue;
        accrueVisible(state);
        // performance.now() keeps moving in a background tab. Stop the view
        // clock here; otherwise the next visible tick would charge the whole
        // hidden gap as reading time. The dwell timer is paused too, so a
        // card that was merely in view before the switch is not captured
        // while hidden.
        state.visibleSince = null;
        if (state.dwellTimer) {
          clearTimeout(state.dwellTimer);
          state.dwellTimer = null;
        }
        harvestView(state);
        state.sighted = false;
      }
      void flushViews();
      return;
    }
    const dwell = settings?.dwellMs ?? 600;
    for (const element of observed) {
      if (!element.isConnected) continue;
      const state = tracked.get(element);
      if (!state || !state.intersecting) continue;
      noteVisible(element, state, dwell);
    }
  }

  function onEnginePageHide(): void {
    for (const element of observed) {
      const state = tracked.get(element);
      if (!state) continue;
      accrueVisible(state);
      harvestView(state);
    }
    void flushViews();
    void flushHealth();
    // A sub-batch queue waits on the 1.2s flush timer, which never fires
    // after navigation/close. Send whatever is still queued before leaving.
    void flush();
  }

  async function applySettings(next: Settings): Promise<void> {
    settings = next;
    // Turning a page context off takes effect now: drop queued drafts that
    // have not been sent yet (anything already archived stays untouched).
    for (const [id, draft] of queue) {
      if (!surfaceAllowed(next, draft.platform, draft.context.surface)) queue.delete(id);
    }
    const shouldRun = next.enabled && hasCaptureConsent(next) && next.platforms[adapter.platform];
    if (shouldRun && !enabled) {
      // The first foreground answer must land before any observer or dwell
      // timer starts, otherwise a background tab gets a head start on capture.
      await syncAttention(!attentionSynced);
      if (stopped || settings !== next || !shouldRun || enabled) {
        // A newer settings pass or stop() won the race; let it own the state.
      } else {
        enabled = true;
        startObservers();
      }
    } else if (!shouldRun && enabled) {
      enabled = false;
      stopObservers();
    }
    if (next.debug) {
      if (!lastDiscovery) {
        // One snapshot when the inspector is switched on; never `coverage:true`
        // here — that extra fallback pass belongs to explicit self-tests.
        lastDiscovery = adapter.discoverItems?.(document)?.diagnostic;
      }
      hud.mount(adapter.platform, adapter.describe?.() ?? "");
    } else hud.unmount();
  }

  /**
   * Dry run of the capture path, requested by the popup. This reads the page
   * synchronously and never writes anything: it answers "would this feed be
   * kept right now?" even while capture is paused. Honest limits: it tests the
   * DOM at this instant (not observer wiring), and a page that has not rendered
   * any card yet can only report "no posts".
   */
  function runSelfTestCore(): CaptureSelfTest {
    const platform = adapter.platform;
    let surface: string | undefined;
    try {
      surface = adapter.surface(new URL(location.href));
    } catch {
      surface = undefined;
    }
    let discovery: ItemDiscoveryDiagnostic | undefined;
    try {
      // Self-test is the one place allowed to pay for `coverage:true`: it
      // finds cards normal discovery would miss and explains a fallback.
      const found = adapter.discoverItems?.(document, { coverage: true });
      discovery = found?.diagnostic;
      const items = found?.items ?? adapter.findItems(document);
      const inViewport = items.filter((item) => {
        const rect = item.getBoundingClientRect();
        return rect.height > 0 && rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
      });
      if (items.length === 0) {
        return {
          ok: false,
          platform,
          code: "no-items",
          reason: "Page not recognised as a feed — open a feed URL and scroll it, then test again.",
          reasonKey: "capture.selftest.pageNotFeed",
          fields: null,
          itemsInDom: 0,
          itemsInViewport: 0,
          surface,
          ...(discovery ? { discovery } : {}),
        };
      }
      const inViewportSet = new Set(inViewport);
      const indexed = items.map((item, index) => ({ item, index }));
      // Read a bounded sample of every matched card, in viewport-first order
      // so the card the user is looking at is never left out of the report.
      const ordered = [
        ...indexed.filter(({ item }) => inViewportSet.has(item)),
        ...indexed.filter(({ item }) => !inViewportSet.has(item)),
      ].slice(0, FIELD_COVERAGE_MAX_ITEMS);
      const candidates: CoverageCandidate[] = [];
      for (const { item, index } of ordered) {
        const inView = inViewportSet.has(item);
        try {
          candidates.push({ index, inViewport: inView, draft: adapter.extract(item) });
        } catch (error) {
          candidates.push({
            index,
            inViewport: inView,
            draft: null,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      candidates.sort((a, b) => a.index - b.index);
      const coverage = coverageFromCandidates(items.length, candidates);
      // Prefer what the user can actually see; fall back to whatever is mounted.
      const draft =
        candidates.find((candidate) => candidate.inViewport && candidate.draft)?.draft ??
        candidates.find((candidate) => candidate.draft)?.draft ??
        null;
      if (!draft) {
        return {
          ok: false,
          platform,
          code: "no-draft",
          reason: `Adapter matched · ${items.length} posts found but none could be extracted.`,
          reasonKey: "capture.selftest.noExtracted",
          reasonVars: { count: items.length },
          fields: null,
          itemsInDom: items.length,
          itemsInViewport: inViewport.length,
          surface,
          coverage,
          ...(discovery ? { discovery } : {}),
        };
      }
      const fields = fieldsFromDraft(draft);
      const missing = [
        fields.author ? null : "author",
        fields.text ? null : "text",
        fields.url ? null : "link",
      ].filter((field): field is "author" | "text" | "link" => field !== null);
      // A media-only card (an Instagram Explore reel, a video with no caption)
      // is still a valid capture: the permalink and the media are the post.
      // Only warn about missing fields when there is nothing else to keep.
      const ok = missing.length === 0 || (!missing.includes("link") && fields.media);
      return {
        ok,
        platform,
        code: ok ? "ok" : "no-draft",
        reason: ok
          ? `Adapter matched · ${items.length} posts in the DOM, ${inViewport.length} above the fold.`
          : `Adapter matched, but the first post is missing ${missing.join(" and ")}.`,
        reasonKey: ok ? "capture.selftest.ok" : "capture.selftest.missingFields",
        reasonVars: ok
          ? { count: items.length, above: inViewport.length }
          : { fields: missing.join(" and ") },
        ...(ok ? {} : { missingFields: missing }),
        fields,
        itemsInDom: items.length,
        itemsInViewport: inViewport.length,
        surface,
        coverage,
        ...(discovery ? { discovery } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        platform,
        code: "error",
        reason: error instanceof Error ? error.message : String(error),
        fields: null,
        itemsInDom: 0,
        itemsInViewport: 0,
        surface,
        ...(discovery ? { discovery } : {}),
      };
    }
  }

  function runSelfTest(): CaptureSelfTest {
    const result = { ...runSelfTestCore(), pendingEnrichment };
    if (result.discovery) recordDiscoveryHealth(result.discovery);
    return result;
  }

  const onRuntimeMessage = (
    message: unknown,
    _sender?: unknown,
    sendResponse?: (response: unknown) => void,
  ): boolean => {
    if (!message || typeof message !== "object") return false;
    const type = (message as { type?: string }).type;
    if (type === "capture/ping") {
      // Deliberately synchronous and independent of the async boot: the
      // background uses this to tell "already attached" from "needs a fresh
      // content script", including on a tab opened before an update.
      sendResponse?.({ ok: true, platform: adapter.platform });
      return false;
    }
    if (type === "capture/selftest") {
      sendResponse?.(runSelfTest());
      return false;
    }
    if (
      type === "capture/attention-changed" &&
      typeof (message as { attended?: unknown }).attended === "boolean"
    ) {
      attentionSynced = true;
      applyAttention((message as { attended: boolean }).attended);
      sendResponse?.({ ok: true });
      return false;
    }
    if (type !== "capture/selection" || !hasCaptureConsent(settings)) return false;
    const selection = window.getSelection();
    let target: HTMLElement | null = null;
    if (selection && selection.rangeCount > 0) {
      const node = selection.getRangeAt(0).startContainer;
      const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
      target = nearestItem(element);
    }
    if (!target) target = itemAtViewportCenter();
    if (target) capture(target, "manual");
    return false;
  };

  browser.runtime.onMessage.addListener(onRuntimeMessage);

  // Follow the locale chosen in Options so any translated helper copy uses the
  // user's current language.
  const onStorageChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string): void => {
    if (areaName !== "local") return;
    if (changes[LOCALE_STORAGE_KEY]) {
      const next = changes[LOCALE_STORAGE_KEY].newValue;
      applyLocale(isLocale(next) ? next : detectLocale());
    }
  };

  browser.storage.onChanged.addListener(onStorageChanged);

  function nearestItem(element: HTMLElement | null): HTMLElement | null {
    let current = element;
    for (let depth = 0; current && depth < 16; depth++) {
      if (adapter.isItem(current)) return current;
      current = current.parentElement;
    }
    return null;
  }

  function itemAtViewportCenter(): HTMLElement | null {
    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;
    const element = document.elementFromPoint(centerX, centerY) as HTMLElement | null;
    return nearestItem(element);
  }

  void (async () => {
    settings = await getSettings();
    // Resolve the persisted locale before the first capture. The core already
    // starts loading at import; awaiting the same promise keeps translations
    // consistent with Options.
    await initLocale();
    hydrateHealth();
    unsubscribeSettings = onSettingsChanged((next) => void applySettings(next));
    if (options.onInvalidated) options.onInvalidated(() => stop());
    await applySettings(settings);
  })();

  function stop(): void {
    stopped = true;
    unsubscribeSettings?.();
    unsubscribeSettings = null;
    stopObservers();
    intersection.disconnect();
    browser.runtime.onMessage.removeListener(onRuntimeMessage);
    browser.storage.onChanged.removeListener(onStorageChanged);
    if (healthTimer) {
      clearTimeout(healthTimer);
      healthTimer = null;
    }
    hud.unmount();
  }

  return stop;
}
