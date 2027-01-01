import { browser } from "wxt/browser";
import { getSettings, hasCaptureConsent, onSettingsChanged, type Settings } from "../settings";
import { sendMessage } from "../messaging";
import { extractProfile, profileLocation, type ProfileLocation } from "../profiles";
import type { Platform, ProfileDraft } from "../types";

const HEARTBEAT_MS = 10_000;
const MIN_VISIT_MS = 1_000;
/** Recovery cadence for the authoritative foreground signal (pushes are prompt). */
const ATTENTION_POLL_MS = 15_000;
/**
 * SPA profiles hydrate their <title>/og: meta a few hundred ms after the route
 * changes. Without a quick retry the first extraction misses and the visit
 * only gets a second chance on the next 10s heartbeat — too late for someone
 * who clicks through in a few seconds.
 */
const START_RETRY_MS = 500;
const START_RETRY_LIMIT_MS = 20_000;
const MAX_SESSION_MS = 6 * 60 * 60_000;
/**
 * Client-side navigation (Facebook/Instagram/Threads all pushState) does not
 * reload the content script. The heartbeat only ticks every 10s, which is too
 * late for a profile opened from the feed and closed again after a few
 * seconds, so while enabled we watch the URL on a cheap one-second cadence.
 */
const NAV_POLL_MS = 1_000;

export interface ProfileVisitOptions {
  onInvalidated?: (callback: () => void) => void;
}

interface Session {
  location: ProfileLocation;
  draft: ProfileDraft;
  startedAt: number;
  lastFlushAt: number;
  /** Foreground time not yet sent to the background worker. */
  pendingMs: number;
  newVisit: boolean;
}

/**
 * Author-page tracking.
 *
 * Unlike feed cards, a profile page is one continuous reading session, so the
 * script measures foreground time on the page and flushes it in increments
 * (heartbeat + tab hide + unload). SPA navigation between profiles ends the
 * current session and starts a new one without a reload.
 */
export function startProfileVisit(platform: Platform, options: ProfileVisitOptions = {}): () => void {
  let settings: Settings | null = null;
  let stopped = false;
  let enabled = false;
  /**
   * Foreground attention reported by the background (active tab of a focused,
   * non-minimized window). Profile time is only meaningful while true.
   */
  let attended = document.visibilityState === "visible";
  let attentionSynced = false;
  let session: Session | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDeadline = 0;
  let navTimer: ReturnType<typeof setInterval> | null = null;
  let attentionTimer: ReturnType<typeof setInterval> | null = null;
  let unsubscribeSettings: (() => void) | null = null;

  function canRun(): boolean {
    return (
      !!settings &&
      hasCaptureConsent(settings) &&
      settings.enabled &&
      settings.recordProfiles &&
      settings.platforms[platform] &&
      !stopped
    );
  }

  function elapsedSince(now: number): number {
    if (!session) return 0;
    return Math.min(Math.max(now - session.lastFlushAt, 0), MAX_SESSION_MS);
  }

  function accrue(now: number): void {
    if (!session || !attended || document.visibilityState !== "visible") return;
    session.pendingMs += elapsedSince(now);
    session.lastFlushAt = now;
  }

  function detect(): ProfileLocation | null {
    return profileLocation(location.href, platform);
  }

  function mergeLatestDraft(latest: ProfileDraft): void {
    if (!session) return;
    const handle = session.location.handle;
    const isHandle = (value: string): boolean =>
      value.trim().replace(/^@+/, "").toLowerCase() === handle.trim().replace(/^@+/, "").toLowerCase();
    const latestName = latest.name || handle;
    // Don't replace a hydrated display name with the handle fallback just
    // because a later read happened before new metadata was written.
    const name =
      !isHandle(latestName) || !session.draft.name || isHandle(session.draft.name)
        ? latestName
        : session.draft.name;
    session.draft = {
      ...session.draft,
      name,
      context: { ...session.draft.context, sourceName: name },
      avatar: latest.avatar ?? session.draft.avatar,
      bio: latest.bio ?? session.draft.bio,
      followersLabel: latest.followersLabel ?? session.draft.followersLabel,
      followers: latest.followers ?? session.draft.followers,
    };
  }

  function refreshDraftFromPage(): void {
    if (!session || detect()?.handle !== session.location.handle) return;
    const latest = extractProfile({
      document,
      url: session.location.url,
      platform,
      handle: session.location.handle,
    });
    if (latest) mergeLatestDraft(latest);
  }

  function startSession(location: ProfileLocation): void {
    const draft = extractProfile({
      document,
      url: location.url,
      platform,
      handle: location.handle,
    });
    if (!draft) return;
    const now = performance.now();
    session = {
      location,
      draft,
      startedAt: now,
      lastFlushAt: now,
      pendingMs: 0,
      newVisit: true,
    };
  }

  function endSession(): void {
    if (!session) return;
    accrue(performance.now());
    void flush();
    session = null;
  }

  async function flush(): Promise<void> {
    if (!session) return;
    // Follower counts, bios and avatars often hydrate after first paint; fold
    // whatever the page has now into the draft before sending it.
    // Only fold the live page into this session while it is still the same
    // profile. After pushState to another profile (or back to the feed),
    // endSession() flushes the old session — reading the new document here
    // would rename the old visit to the new profile's name.
    const latest =
      detect()?.handle === session.location.handle
        ? extractProfile({
            document,
            url: session.location.url,
            platform,
            handle: session.location.handle,
          })
        : null;
    if (latest) mergeLatestDraft(latest);
    const ms = Math.round(session.pendingMs);
    if (ms < MIN_VISIT_MS && !session.newVisit) return;
    if (ms < MIN_VISIT_MS) {
      // A bounce: keep the reading-time at zero but still remember the profile.
    }
    const message = {
      draft: session.draft,
      ms: Math.max(ms, 0),
      newVisit: session.newVisit,
    };
    session.pendingMs = 0;
    session.newVisit = false;
    const response = await sendMessage<{ ok: boolean }>({ type: "capture/profile", visit: message });
    if (!response && session) {
      // The worker can be asleep or reloading; give the time back and retry on
      // the next heartbeat instead of losing the visit.
      session.pendingMs += message.ms;
      session.newVisit = message.newVisit;
    }
  }

  function clearRetry(): void {
    if (!retryTimer) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  function tryStart(): void {
    retryTimer = null;
    if (stopped || !canRun() || !attended || document.visibilityState !== "visible") return;
    const current = detect();
    if (!current) {
      endSession();
      return;
    }
    startSession(current);
    if (session) {
      retryDeadline = 0;
      return;
    }
    if (performance.now() < retryDeadline) {
      retryTimer = setTimeout(tryStart, START_RETRY_MS);
    }
  }

  function scheduleRetry(): void {
    if (retryTimer || stopped) return;
    if (!retryDeadline) retryDeadline = performance.now() + START_RETRY_LIMIT_MS;
    retryTimer = setTimeout(tryStart, START_RETRY_MS);
  }

  function tick(): void {
    if (!canRun() || !attended || document.visibilityState !== "visible") return;
    const current = detect();
    if (!current) {
      endSession();
      return;
    }
    if (!session) {
      startSession(current);
      if (!session) scheduleRetry();
      return;
    }
    if (current.handle !== session.location.handle) {
      endSession();
      startSession(current);
      return;
    }
    accrue(performance.now());
    void flush();
  }

  /**
   * One-second URL watch. Without it a content script booted on a non-profile
   * page (e.g. the home feed) never noticed a pushState navigation into a
   * profile: the timer/listeners were only installed when the first detect()
   * already found one. Any route change now goes through the same tick() path
   * as the heartbeat, which starts, ends or swaps the session as needed.
   */
  function pollRoute(): void {
    if (stopped || !enabled || !attended || document.visibilityState !== "visible") return;
    const current = detect();
    if (!session) {
      if (current) tick();
      return;
    }
    if (!current || current.handle !== session.location.handle) tick();
    else refreshDraftFromPage();
  }

  function onVisibility(): void {
    if (document.visibilityState === "hidden") {
      if (session) {
        accrue(performance.now());
        void flush();
      }
      return;
    }
    if (!attended) return;
    if (session) session.lastFlushAt = performance.now();
  }

  /**
   * React to the background's foreground verdict. On leaving, accrue only the
   * time up to now and flush it; while away neither the heartbeat nor URL
   * polling may start or extend a visit.
   */
  function applyAttention(next: boolean): void {
    if (stopped || attended === next) return;
    if (!next) {
      accrue(performance.now());
      if (session) void flush();
    }
    attended = next;
    if (next && session) session.lastFlushAt = performance.now();
    if (next && enabled && !session) tryStart();
  }

  async function syncAttention(initial = false): Promise<void> {
    const response = await sendMessage<{ attended?: unknown }>({ type: "capture/attention" });
    if (stopped) return;
    if (response && typeof response.attended === "boolean") {
      attentionSynced = true;
      applyAttention(response.attended);
      return;
    }
    // Older worker or a unit-test double: fall back to page visibility.
    if (initial && !attentionSynced) {
      attentionSynced = true;
      applyAttention(document.visibilityState === "visible");
    }
  }

  function onRuntimeMessage(message: unknown): void {
    if (!message || typeof message !== "object") return;
    const data = message as { type?: unknown; attended?: unknown };
    if (data.type !== "capture/attention-changed" || typeof data.attended !== "boolean") return;
    attentionSynced = true;
    applyAttention(data.attended);
  }

  function onPageHide(): void {
    if (!session) return;
    accrue(performance.now());
    void flush();
  }

  function onBeforeUnload(): void {
    if (!session) return;
    accrue(performance.now());
    void flush();
  }

  function start(): void {
    if (stopped) return;
    // Install the watchers even when this is not a profile page right now.
    // Sites pushState in and out of profiles without a reload, so a content
    // script that booted on the home feed must keep watching for the URL to
    // become a profile (a profile opened from the feed once never
    // produced a visit record because this used to return before wiring any
    // timer or listener).
    if (timer) clearInterval(timer);
    timer = setInterval(tick, HEARTBEAT_MS);
    if (navTimer) clearInterval(navTimer);
    navTimer = setInterval(pollRoute, NAV_POLL_MS);
    if (attentionTimer) clearInterval(attentionTimer);
    attentionTimer = setInterval(() => void syncAttention(), ATTENTION_POLL_MS);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    if (!attended || document.visibilityState !== "visible") return;
    const current = detect();
    if (!current) return;
    startSession(current);
    if (!session) scheduleRetry();
  }

  function stopTimers(): void {
    clearRetry();
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (navTimer) {
      clearInterval(navTimer);
      navTimer = null;
    }
    if (attentionTimer) {
      clearInterval(attentionTimer);
      attentionTimer = null;
    }
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("beforeunload", onBeforeUnload);
  }

  async function applySettings(next: Settings): Promise<void> {
    settings = next;
    const shouldRun = canRun();
    if (shouldRun && !enabled) {
      await syncAttention(!attentionSynced);
      if (!stopped && settings === next && shouldRun && !enabled) {
        enabled = true;
        start();
      }
    } else if (!shouldRun && enabled) {
      enabled = false;
      endSession();
      stopTimers();
    }
  }

  void (async () => {
    settings = await getSettings();
    if (browser.runtime?.onMessage) browser.runtime.onMessage.addListener(onRuntimeMessage);
    unsubscribeSettings = onSettingsChanged((next) => void applySettings(next));
    if (!settings.recordProfiles) return;
    if (options.onInvalidated) {
      options.onInvalidated(() => {
        stop();
      });
    }
    await applySettings(settings);
  })();

  function stop(): void {
    stopped = true;
    enabled = false;
    unsubscribeSettings?.();
    unsubscribeSettings = null;
    if (session) {
      accrue(performance.now());
      void flush();
    }
    session = null;
    stopTimers();
    browser.runtime?.onMessage?.removeListener(onRuntimeMessage);
    void browser;
  }

  return stop;
}
