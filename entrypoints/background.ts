import { browser } from "wxt/browser";
import type { ScriptPublicPath } from "wxt/utils/inject-script";
import {
  addPostViews,
  countPosts,
  countProfiles,
  countSinceForPlatform,
  deletePost,
  findExpired,
  getCollections,
  getPost,
  metaGet,
  metaSet,
  putSnapshot,
  recordProfileVisit,
  repairArchive,
  upsertPosts,
} from "@/lib/db";
import { extractPageDraft } from "@/lib/capture/page";
import {
  createContentScriptLocator,
  type ContentScriptManifestEntry,
} from "@/lib/capture/content-script-locator";
import {
  CAPTURE_HEALTH_KEY,
  normalizeHealthMap,
  type CaptureHealthMap,
  type CaptureHealthResponse,
  type CaptureSelfTest,
} from "@/lib/capture/health";
import { AUTO_PLATFORMS, platformForUrl } from "@/lib/platforms";
import { libraryHashFor } from "@/lib/library-route";
import { makePostId } from "@/lib/canonical";
import { snapshotBlobFromWire } from "@/lib/capture/snapshot";
import { addSavedPostToDefaultCollection } from "@/lib/default-collection";
import { SETTINGS_STORAGE_KEY, ensureSettings, getSettings, hasCaptureConsent } from "@/lib/settings";
import type {
  AttentionResponse,
  CaptureResponse,
  MediaSnapshotResponse,
  PageCaptureResponse,
  AfterseeMessage,
  VisitInfo,
} from "@/lib/messaging";
import { isAttendedTab } from "@/lib/capture/attention";
import {
  LOCALE_STORAGE_KEY,
  detectLocale,
  readStoredLocale,
  translate,
  type Locale,
  type MessageKey,
  type TranslateVars,
} from "@/lib/i18n-core";
import type { Platform, PostDraft } from "@/lib/types";
import { MAX_POSTS_PER_MESSAGE, normalizeDraft } from "@/lib/validate";
import { registerUninstallSurvey } from "@/lib/uninstall-survey";

const RETENTION_ALARM = "aftersee-retention";
const BADGE_TIMEOUT_MS = 2_500;
const SELF_TEST_TIMEOUT_MS = 2_500;
const ATTACH_PING_TIMEOUT_MS = 500;
const ATTACH_VERIFY_ATTEMPTS = 5;
const ATTACH_VERIFY_DELAY_MS = 120;
const BOOT_REPAIR_SESSION_KEY = "capture-boot-repair";
const PROFILE_AVATAR_REPAIR_KEY = "migration:profile-avatars-v1";

const contentScriptLocator = createContentScriptLocator(
  (browser.runtime.getManifest().content_scripts ?? []) as ContentScriptManifestEntry[],
);

let badgeTimer: ReturnType<typeof setTimeout> | null = null;

async function requireConsent(): Promise<boolean> {
  if (hasCaptureConsent(await getSettings())) return true;
  await browser.tabs.create({ url: browser.runtime.getURL("/welcome.html") });
  return false;
}

function isSupportedTabUrl(value: string | undefined): boolean {
  return (
    typeof value === "string" &&
    /^https:\/\//i.test(value) &&
    contentScriptLocator.filesFor(value).length > 0
  );
}

async function flashBadge(count: number): Promise<void> {
  if (count <= 0) return;
  try {
    await browser.action.setBadgeBackgroundColor({ color: "#B06A24" });
    await browser.action.setBadgeText({ text: `+${Math.min(count, 99)}` });
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
      void browser.action.setBadgeText({ text: "" });
    }, BADGE_TIMEOUT_MS);
  } catch {
    // Badge is decorative; never let it break capture.
  }
}

async function openLibrary(params: { since?: number; postId?: string } = {}): Promise<void> {
  const hash = libraryHashFor({ since: params.since, postId: params.postId });
  const url = browser.runtime.getURL("/library.html") + hash;
  await browser.tabs.create({ url });
}

async function savePage(tabId: number): Promise<PageCaptureResponse> {
  try {
    if (!hasCaptureConsent(await getSettings())) {
      return {
        ok: false,
        error: "Agree to the data notice on the welcome page before saving a page.",
        errorKey: "capture.pageError.consent",
      };
    }
    const tab = await browser.tabs.get(tabId);
    if (!tab.url || !/^https?:/i.test(tab.url)) {
      return {
        ok: false,
        error: "This page cannot be saved (only http and https pages).",
        errorKey: "capture.pageError.notHttp",
      };
    }
    // `activeTab` is granted by the click that triggered this call, so the
    // generic capture needs no install-time "read all sites" permission.
    const injection = await browser.scripting.executeScript({
      target: { tabId },
      func: extractPageDraft,
    });
    const draft = injection?.[0]?.result;
    if (!draft) {
      return {
        ok: false,
        error: "No readable post or article was found on this page.",
        errorKey: "capture.pageError.noContent",
      };
    }

    const normalized = normalizeDraft(draft);
    if (!normalized) {
      return {
        ok: false,
        error: "The page did not contain enough text to keep.",
        errorKey: "capture.pageError.tooShort",
      };
    }

    // "Save this page" is an explicit save: a record created from it must be
    // findable under the library's Bookmarked filter, not just exist silently.
    const result = await upsertPosts([normalized], Date.now(), { saved: true });
    // The saved flag and the default collection should tell the same story.
    const saved = await getPost(makePostId(normalized.platform, normalized.externalId));
    if (saved) {
      const locale = (await readStoredLocale()) ?? detectLocale();
      await addSavedPostToDefaultCollection(
        saved.id,
        translate(locale, "library.collections.defaultName"),
      );
    }
    if (result.created + result.updated > 0) {
      await flashBadge(result.created + result.updated);
    }
    return { ok: true, created: result.created, updated: result.updated, skipped: result.skipped };
  } catch (error) {
    console.error("[aftersee] page capture failed", error);
    const noAccess =
      error instanceof Error && /cannot be scripted|Cannot access|Missing host permission/i.test(error.message);
    return {
      ok: false,
      error: noAccess
        ? "Chrome did not allow access to this page. Try the page itself rather than a browser settings screen."
        : "Could not read this page. Reload it and try again.",
      errorKey: noAccess ? "capture.pageError.noAccess" : "capture.pageError.unreadable",
    };
  }
}

async function readCaptureHealth(): Promise<CaptureHealthMap> {
  try {
    const stored = await browser.storage.local.get(CAPTURE_HEALTH_KEY);
    const map = normalizeHealthMap(stored?.[CAPTURE_HEALTH_KEY]);
    const health: CaptureHealthMap = {};
    for (const platform of AUTO_PLATFORMS) {
      if (map[platform]) health[platform] = map[platform];
    }
    return health;
  } catch {
    return {};
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * Serialized into the tab. Deliberately generic: without the platform adapter
 * it can only count article-ish cards, so it never claims a successful match.
 */
function probeFeedInPage(): { items: number; inViewport: number } {
  const cards = Array.from(document.querySelectorAll<HTMLElement>("article, [role='article']"));
  let inViewport = 0;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (rect.height > 0 && rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight) {
      inViewport += 1;
    }
  }
  return { items: cards.length, inViewport };
}

function notInjectedFallback(
  platform: Platform,
  reason: string,
  reasonKey?: MessageKey,
  reasonVars?: TranslateVars,
): CaptureSelfTest {
  return {
    ok: false,
    platform: platform === "web" ? null : platform,
    code: "not-injected",
    reason,
    ...(reasonKey ? { reasonKey } : {}),
    ...(reasonVars ? { reasonVars } : {}),
    fields: null,
    itemsInDom: 0,
    itemsInViewport: 0,
  };
}

/**
 * Ask the content script WXT already injected into a supported feed. This
 * needs neither `tabs` nor `activeTab`: manifest-declared content scripts
 * exist on their match patterns, so messaging them works even when the tab's
 * URL is hidden (popup opened as a tab, activeTab not granted). Rejections
 * (no receiver) and timeouts both resolve to null.
 */
async function askContentScript(tabId: number): Promise<CaptureSelfTest | null> {
  try {
    const reply = await withTimeout(
      browser.tabs.sendMessage(tabId, { type: "capture/selftest" }) as Promise<CaptureSelfTest | null>,
      SELF_TEST_TIMEOUT_MS,
    );
    if (reply && typeof reply === "object" && "code" in reply) return reply;
  } catch {
    // No content script receiver in this tab (or the tab is gone).
  }
  return null;
}

const attachingTabs = new Map<number, Promise<boolean>>();
let repairTimer: ReturnType<typeof setTimeout> | null = null;

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A synchronous content-script reply proves the current document is covered. */
async function pingContentScript(tabId: number): Promise<boolean> {
  try {
    const reply = await withTimeout(
      browser.tabs.sendMessage(tabId, { type: "capture/ping" }) as Promise<{
        ok?: unknown;
        platform?: unknown;
      } | null>,
      ATTACH_PING_TIMEOUT_MS,
    );
    return Boolean(reply && reply.ok === true && typeof reply.platform === "string");
  } catch {
    return false;
  }
}

async function waitForContentScript(tabId: number): Promise<boolean> {
  for (let attempt = 0; attempt < ATTACH_VERIFY_ATTEMPTS; attempt++) {
    if (attempt > 0) await pause(ATTACH_VERIFY_DELAY_MS);
    if (await pingContentScript(tabId)) return true;
  }
  return false;
}

/**
 * Make sure an already-open feed document has a live Aftersee content script.
 *
 * A manifest content script only runs on the next document. After an install
 * or an update, an existing tab can therefore keep its old document (or no
 * script at all) until it is closed. With host access declared for the feeds,
 * the background can inject the *same* manifest files and then verify that
 * the new script answers. It never injects twice: a successful synchronous
 * ping short-circuits the repair.
 */
async function attachTabIfNeeded(tab: {
  id?: number;
  url?: string;
  status?: string;
  discarded?: boolean;
}): Promise<boolean> {
  const tabId = tab.id;
  const url = tab.url;
  if (typeof tabId !== "number" || !url || !isSupportedTabUrl(url)) {
    return false;
  }
  if (tab.discarded || tab.status === "loading") {
    return false;
  }

  const inFlight = attachingTabs.get(tabId);
  if (inFlight) return inFlight;

  const task = (async (): Promise<boolean> => {
    const settings = await getSettings();
    if (!hasCaptureConsent(settings)) {
      return false;
    }
    const platform = platformForUrl(url);
    if (platform === "web" || !settings.platforms[platform]) {
      return false;
    }

    if (await pingContentScript(tabId)) {
      return true;
    }
    const files = contentScriptLocator.filesFor(url);
    if (files.length === 0) {
      return false;
    }

    try {
      // The manifest stores these paths relative to the extension root
      // (`content-scripts/x.js`); WXT's generated PublicPath type adds a
      // leading slash for its own `injectScript` helper. The runtime value is
      // exactly what Chrome already loads from manifest.content_scripts.
      await browser.scripting.executeScript({
        target: { tabId },
        files: files as unknown as ScriptPublicPath[],
      });
    } catch (error) {
      // The tab may have navigated or closed between the event and the call.
      console.warn("[aftersee] could not re-attach a feed content script", error);
      return false;
    }
    return waitForContentScript(tabId);
  })();

  attachingTabs.set(tabId, task);
  try {
    return await task;
  } finally {
    if (attachingTabs.get(tabId) === task) attachingTabs.delete(tabId);
  }
}

async function repairOpenFeedTabs(): Promise<void> {
  try {
    const tabs = await browser.tabs.query({});
    await Promise.all(tabs.map((tab) => attachTabIfNeeded(tab)));
  } catch (error) {
    console.warn("[aftersee] could not inspect open tabs for capture repair", error);
  }
}

/** Ask Chrome whether a tab is the active tab of a focused, non-minimized window. */
async function senderTabAttended(tabId: number): Promise<boolean> {
  try {
    const tab = await browser.tabs.get(tabId);
    // Firefox for Android has no window-focus API. There, the active tab plus
    // the content script's own document visibility is the best available pair.
    if (!browser.windows?.get) return tab.active === true;
    if (typeof tab.windowId !== "number") return false;
    const win = await browser.windows.get(tab.windowId);
    return isAttendedTab(tab, win);
  } catch {
    // The tab/window closed between the message and this lookup.
    return false;
  }
}

/**
 * Push the authoritative foreground state to every supported feed tab.
 * Focusing/minimizing a window and switching tabs all change it without a DOM
 * event in the content page, so event pushes (with a content-side poll as a
 * recovery net) replace the unreliable document.visibilityState check.
 */
async function broadcastAttention(): Promise<void> {
  try {
    if (!browser.windows?.getAll) return;
    const [tabs, windows] = await Promise.all([browser.tabs.query({}), browser.windows.getAll()]);
    const windowById = new Map<number, (typeof windows)[number]>();
    for (const win of windows) {
      if (typeof win.id === "number") windowById.set(win.id, win);
    }
    await Promise.all(
      tabs.map(async (tab) => {
        if (typeof tab.id !== "number" || !isSupportedTabUrl(tab.url)) return;
        const win = typeof tab.windowId === "number" ? windowById.get(tab.windowId) : undefined;
        const attended = isAttendedTab(tab, win);
        try {
          await browser.tabs.sendMessage(tab.id, {
            type: "capture/attention-changed",
            attended,
          } satisfies AfterseeMessage);
        } catch {
          // No live content script in this tab (for example a discarded one).
        }
      }),
    );
  } catch (error) {
    console.warn("[aftersee] could not broadcast tab attention", error);
  }
}

/** Coalesce the burst of tab/complete events a page reload produces. */
function scheduleFeedRepair(): void {
  if (repairTimer) clearTimeout(repairTimer);
  repairTimer = setTimeout(() => {
    repairTimer = null;
    void repairOpenFeedTabs();
  }, 120);
}

/**
 * The service worker starts many times per browser session. `storage.session`
 * is cleared on browser restart and extension update/reload, so this runs the
 * broad sweep exactly when a new document/script generation can be missing a
 * content script — without pinging every feed tab on every wake.
 */
async function repairOpenFeedTabsOncePerSession(): Promise<void> {
  try {
    const stored = await browser.storage.session.get(BOOT_REPAIR_SESSION_KEY);
    if (stored?.[BOOT_REPAIR_SESSION_KEY]) return;
    await browser.storage.session.set({ [BOOT_REPAIR_SESSION_KEY]: true });
  } catch {
    // Session storage is an optimisation, not a requirement.
  }
  await repairOpenFeedTabs();
}

function unrecognisedTab(platform: Platform): CaptureSelfTest {
  return {
    ok: false,
    platform: platform === "web" ? null : platform,
    code: "unrecognised",
    reason: "This page is not a watched feed — open a supported feed URL (Instagram, X, Reddit, YouTube…) and test again.",
    reasonKey: "capture.selftest.notFeed",
    fields: null,
    itemsInDom: 0,
    itemsInViewport: 0,
  };
}

/**
 * "Test capture on this page":
 * 1. ask the content script that WXT already injected for its platform (it owns
 *    the adapter, so it can report per-field extraction). This is tried first
 *    because it needs no URL access — the earlier order treated every tab
 *    whose URL was hidden as "not a watched feed" before asking;
 * 2. if nobody answers, run the same single-flight re-attach used by tab
 *    lifecycle events, then ask the fresh content script again;
 * 3. only then read the tab URL: a visible, unsupported URL is honestly "not a
 *    watched feed" (distinct from a feed whose content script is not attached);
 * 4. otherwise fall back to `scripting.executeScript`, which the toolbar popup
 *    click has authorized via `activeTab`, and report a heuristic only.
 */
async function selfTest(tabId: number): Promise<CaptureSelfTest> {
  // 1. Content script first: it knows the adapter and does not need activeTab.
  const fromContentScript = await askContentScript(tabId);
  if (fromContentScript) return fromContentScript;

  // 2. A supported tab opened before install/update may have no script yet.
  // Repair it now rather than only telling the user to reload.
  try {
    const current = await browser.tabs.get(tabId);
    if (await attachTabIfNeeded(current)) {
      const repaired = await askContentScript(tabId);
      if (repaired) return repaired;
    }
  } catch {
    // Fall through to the existing diagnostics below.
  }

  // 2. No content script answered. Read what we can about the tab.
  let tabUrl = "";
  try {
    const tab = await browser.tabs.get(tabId);
    tabUrl = tab.url ?? "";
  } catch {
    return notInjectedFallback(
      "web",
      "The tab is no longer available — reopen the page and test again.",
      "capture.selftest.tabGone",
    );
  }
  const platform = platformForUrl(tabUrl);
  if (tabUrl && !isSupportedTabUrl(tabUrl)) {
    // The URL is visible and this is a known non-feed page.
    return unrecognisedTab(platform);
  }
  // 3. Supported URL or hidden URL: probe the page so we can distinguish
  // "empty page" from "content script missing" from "no permission at all".
  try {
    const injection = await browser.scripting.executeScript({ target: { tabId }, func: probeFeedInPage });
    const probe = injection?.[0]?.result;
    if (!probe) {
      return notInjectedFallback(
        platform,
        "Could not inspect this tab — reload the page and test again.",
        "capture.selftest.couldNotInspect",
      );
    }
    if (probe.items === 0) {
      return {
        ok: false,
        platform: platform === "web" ? null : platform,
        code: "not-injected",
        reason: tabUrl
          ? "No content script answered and no posts are visible yet. Reload the tab so Aftersee can attach, then scroll the feed and test again."
          : "No content script answered and no posts are visible on this tab. If this is a feed, reload the tab so Aftersee can attach and test again; if it is not a supported feed, open a feed page and test again.",
        reasonKey: tabUrl ? "capture.selftest.noPostsYet" : "capture.selftest.noPostsHidden",
        fields: null,
        itemsInDom: probe.items,
        itemsInViewport: probe.inViewport,
      };
    }
    return {
      ok: false,
      platform: platform === "web" ? null : platform,
      code: "not-injected",
      reason: `Found ${probe.items} posts with the fallback probe, but no Aftersee content script is attached. Reload the tab.`,
      reasonKey: "capture.selftest.fallbackProbe",
      reasonVars: { count: probe.items },
      fields: null,
      itemsInDom: probe.items,
      itemsInViewport: probe.inViewport,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/cannot be scripted|Cannot access|Missing host permission|permission/i.test(message)) {
      return {
        ok: false,
        platform: platform === "web" ? null : platform,
        code: "not-injected",
        reason: tabUrl
          ? "Chrome did not allow access to this tab. Open the feed page itself and click the Aftersee icon, then test again."
          : "Chrome did not give Aftersee permission to inspect this tab (activeTab was not granted). Open the feed, click the Aftersee toolbar icon, and run the test again — or reload the feed tab so its content script attaches.",
        reasonKey: tabUrl ? "capture.selftest.noAccessVisible" : "capture.selftest.noAccessHidden",
        fields: null,
        itemsInDom: 0,
        itemsInViewport: 0,
      };
    }
    return notInjectedFallback(
      platform,
      "Could not test this page. Reload it and try again.",
      "capture.selftest.couldNotTest",
    );
  }
}

async function handleMessage(
  message: AfterseeMessage,
  sender: { tab?: { url?: string; id?: number } },
): Promise<unknown> {
  switch (message.type) {
    case "ping":
      return { ok: true };

    case "capture/batch": {
      if (!hasCaptureConsent(await getSettings()) || !isSupportedTabUrl(sender.tab?.url)) {
        return { created: 0, updated: 0, skipped: 0 } satisfies CaptureResponse;
      }
      const raw = Array.isArray(message.items) ? message.items.slice(0, MAX_POSTS_PER_MESSAGE) : [];
      const items = raw
        .map(normalizeDraft)
        .filter((draft): draft is PostDraft => draft !== null);
      const result = await upsertPosts(items);
      if (result.created + result.updated > 0) {
        await flashBadge(result.created + result.updated);
      }
      const response: CaptureResponse = { ...result };
      return response;
    }

    case "capture/media": {
      // A local fallback frame, sent by a content script on a supported feed.
      // Fail-open: any validation / quota failure is just "not stored".
      const settings = await getSettings();
      if (!hasCaptureConsent(settings) || !isSupportedTabUrl(sender.tab?.url) || !settings.mediaSnapshots) {
        return { ok: false } satisfies MediaSnapshotResponse;
      }
      const key = typeof message.key === "string" ? message.key.trim() : "";
      if (!key) return { ok: false } satisfies MediaSnapshotResponse;
      // Chrome JSON-serializes sendMessage arguments, so the content script
      // sends base64 text and snapshotBlobFromWire rebuilds the Blob.
      const blob = snapshotBlobFromWire(message);
      if (!blob) return { ok: false } satisfies MediaSnapshotResponse;
      const mime = typeof message.mime === "string" && message.mime ? message.mime : "image/jpeg";
      const budgetBytes = Math.max(0, settings.mediaBudgetMb) * 1024 * 1024;
      const record = await putSnapshot(
        { key, bytes: blob, mime },
        { budgetBytes },
      );
      return (record ? { ok: true, key: record.key } : { ok: false }) satisfies MediaSnapshotResponse;
    }

    case "capture/visit": {
      if (!hasCaptureConsent(await getSettings()) || !isSupportedTabUrl(sender.tab?.url)) {
        return { count: 0, lastVisit: null } satisfies VisitInfo;
      }
      const platform = message.platform;
      const key = `visit:${platform}`;
      const lastVisit = await metaGet<number>(key);
      const now = Date.now();
      await metaSet(key, now);
      if (!lastVisit) return { count: 0, lastVisit: null } satisfies VisitInfo;
      const count = await countSinceForPlatform(platform, lastVisit);
      return { count, lastVisit } satisfies VisitInfo;
    }

    case "capture/views": {
      // Reading time is only meaningful for cards that were actually stored.
      if (!hasCaptureConsent(await getSettings()) || !isSupportedTabUrl(sender.tab?.url)) return { written: 0 };
      const items = Array.isArray(message.items) ? message.items : [];
      const written = await addPostViews(
        items.filter((item) => typeof item.id === "string" && Number.isFinite(item.ms)),
      );
      return { written };
    }

    case "capture/attention": {
      const tabId = sender.tab?.id;
      const attended = typeof tabId === "number" ? await senderTabAttended(tabId) : false;
      return { attended } satisfies AttentionResponse;
    }

    case "capture/profile": {
      if (!hasCaptureConsent(await getSettings()) || !isSupportedTabUrl(sender.tab?.url)) return { ok: false };
      const visit = message.visit;
      if (!visit || typeof visit.ms !== "number" || visit.ms < 0) return { ok: false };
      const profile = await recordProfileVisit({
        draft: visit.draft,
        ms: visit.ms,
        newVisit: visit.newVisit !== false,
      });
      return profile ? { ok: true, profileId: profile.id } : { ok: false };
    }

    case "ui/open-library":
      await openLibrary({ since: message.since, postId: message.postId });
      return { ok: true };

    case "retention/run": {
      const removed = await runRetention();
      return { ok: true, removed } satisfies { ok: true; removed: number };
    }

    case "db/stats": {
      const [posts, profiles] = await Promise.all([countPosts(), countProfiles()]);
      return { posts, profiles };
    }

    case "capture/selection":
      return { ok: true };

    case "capture/health": {
      const [health, settings] = await Promise.all([readCaptureHealth(), getSettings()]);
      const enabled = AUTO_PLATFORMS.filter((platform) => settings.platforms[platform]);
      const visits: Partial<Record<Platform, number>> = {};
      await Promise.all(
        enabled.map(async (platform) => {
          const lastVisit = await metaGet<number>(`visit:${platform}`);
          if (lastVisit) visits[platform] = lastVisit;
        }),
      );
      return { health, enabled, visits, now: Date.now() } satisfies CaptureHealthResponse;
    }

    case "capture/selftest": {
      const tabId = message.tabId ?? sender.tab?.id;
      if (!tabId) {
        return {
          ok: false,
          platform: null,
          code: "error",
          reason: "No active tab — open a feed page first.",
          reasonKey: "capture.selftest.noActiveTab",
          fields: null,
          itemsInDom: 0,
          itemsInViewport: 0,
        } satisfies CaptureSelfTest;
      }
      return selfTest(tabId);
    }

    case "capture/page": {
      const tabId = message.tabId ?? sender.tab?.id;
      if (!tabId) {
        return {
          ok: false,
          error: "No active tab to save.",
          errorKey: "capture.pageError.noActiveTab",
        } satisfies PageCaptureResponse;
      }
      return savePage(tabId);
    }

    default:
      return null;
  }
}

async function runRetention(): Promise<number> {
  const settings = await getSettings();
  let removed = 0;
  if (settings.retentionDays > 0) {
    const cutoff = Date.now() - settings.retentionDays * 86_400_000;
    const expired = await findExpired(cutoff);
    const collected = new Set<string>();
    for (const collection of await getCollections()) {
      for (const id of collection.postIds) collected.add(id);
    }
    for (const post of expired) {
      // Re-check flags: the user may have saved it while the sweep ran.
      const fresh = await getPost(post.id);
      if (fresh && !fresh.saved && fresh.tags.length === 0 && !collected.has(fresh.id)) {
        await deletePost(fresh.id);
        removed += 1;
      }
    }
  }
  return removed;
}

const MAINTENANCE_INTERVAL_MS = 12 * 60 * 60_000;

/**
 * The service worker wakes for many reasons. Retention and media pruning are
 * cheap but not free, so run them at most twice a day outside the alarm.
 */
async function maybeRunMaintenance(): Promise<void> {
  const last = (await metaGet<number>("maintenance:last")) ?? 0;
  if (Date.now() - last < MAINTENANCE_INTERVAL_MS) return;
  await metaSet("maintenance:last", Date.now());
  await runRetention();
}

async function repairProfileAvatarsOnce(): Promise<void> {
  if (await metaGet<boolean>(PROFILE_AVATAR_REPAIR_KEY)) return;
  await repairArchive();
  await metaSet(PROFILE_AVATAR_REPAIR_KEY, true);
}

async function ensureAlarms(): Promise<void> {
  const existing = await browser.alarms.get(RETENTION_ALARM);
  if (!existing) {
    await browser.alarms.create(RETENTION_ALARM, { periodInMinutes: 720 });
  }
}

const SAVE_MENU_ID = "aftersee-save";
const SAVE_PAGE_MENU_ID = "aftersee-save-page";
// Firefox for Android does not expose these desktop-only APIs. Keeping the
// optional values here avoids crashing the whole background entry module when
// it registers its top-level listeners there.
const contextMenus = browser.contextMenus as typeof browser.contextMenus | undefined;
const commands = browser.commands as typeof browser.commands | undefined;
const SAVE_POST_URL_PATTERNS = [
  "*://*.facebook.com/*",
  "*://*.instagram.com/*",
  "*://*.threads.com/*",
  "*://*.threads.net/*",
  "*://*.x.com/*",
  "*://*.twitter.com/*",
  "*://*.xiaohongshu.com/*",
  "*://*.rednote.com/*",
  "*://*.reddit.com/*",
];

/**
 * Remove every context menu, waiting for the browser to finish. Firefox's
 * promise-based `browser.*` rejects a callback argument while older Chrome
 * accepts only the callback form, so try the promise form first and fall back
 * to a callback.
 */
async function clearContextMenus(): Promise<void> {
  if (!contextMenus) return;
  const removeAll = contextMenus.removeAll as unknown as (callback?: () => void) => unknown;
  const removeWithCallback = (): Promise<void> =>
    new Promise((resolve) => {
      try {
        removeAll(() => resolve());
      } catch {
        resolve();
      }
    });
  try {
    const result = removeAll();
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      await Promise.resolve(result).catch(() => undefined);
      return;
    }
    // Callback-only implementation: nothing waited for; issue the callback form
    // so creation happens after removal has been acknowledged.
    await removeWithCallback();
  } catch {
    await removeWithCallback();
  }
}

function createContextMenus(locale: Locale): void {
  if (!contextMenus) return;
  contextMenus.create({
    id: SAVE_MENU_ID,
    title: translate(locale, "capture.menu.savePost"),
    contexts: ["page", "selection", "link"],
    documentUrlPatterns: SAVE_POST_URL_PATTERNS,
  });
  contextMenus.create({
    id: SAVE_PAGE_MENU_ID,
    title: translate(locale, "capture.menu.savePage"),
    contexts: ["page", "selection", "link"],
    documentUrlPatterns: ["http://*/*", "https://*/*"],
  });
}

// Rebuilds are chained so a storage change, worker startup and onInstalled can
// never interleave removeAll/create and leave duplicate or missing menu items.
let contextMenuRebuild: Promise<void> = Promise.resolve();

function rebuildContextMenus(): Promise<void> {
  const run = async (): Promise<void> => {
    try {
      const locale = (await readStoredLocale()) ?? detectLocale();
      await clearContextMenus();
      createContextMenus(locale);
    } catch (error) {
      console.error("[aftersee] failed to rebuild context menus", error);
    }
  };
  const next = contextMenuRebuild.then(run, run);
  contextMenuRebuild = next;
  return next;
}

/**
 * Weibo image CDNs reject header-less background fetches (the anti-hotlink
 * check wants a weibo.com Referer). Rule is session-scoped and narrowly
 * constrained: only images from sinaimg.cn, only requests initiated by this
 * extension's own pages (initiator = extension id, including the library tab
 * and worker), never ordinary page loads.
 */
const SNAPSHOT_REFERER_RULE_ID = 9071;
const SNAPSHOT_REFERER_URL = "https://weibo.com/";
const SNAPSHOT_REFERER_URL_FILTER = "||sinaimg.cn^";

async function ensureSnapshotRefererRule(): Promise<void> {
  try {
    const dnr = browser.declarativeNetRequest;
    if (!dnr || typeof dnr.updateSessionRules !== "function") return;
    await dnr.updateSessionRules({
      removeRuleIds: [SNAPSHOT_REFERER_RULE_ID],
      addRules: [
        {
          id: SNAPSHOT_REFERER_RULE_ID,
          priority: 1,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Referer", operation: "set", value: SNAPSHOT_REFERER_URL },
            ],
          },
          condition: {
            urlFilter: SNAPSHOT_REFERER_URL_FILTER,
            resourceTypes: ["image"],
            initiatorDomains: [browser.runtime.id],
          },
        },
      ],
    });
  } catch (error) {
    // The fallback is optional; capture must keep working if DNR is missing.
    console.warn("[aftersee] could not install snapshot referer rule", error);
  }
}

export default defineBackground(() => {
  void (async () => {
    await rebuildContextMenus();
    await ensureSettings();
    try {
      await repairProfileAvatarsOnce();
    } catch (error) {
      console.warn("[aftersee] could not repair stored profile avatars", error);
    }
    await ensureAlarms();
    await ensureSnapshotRefererRule();
    try {
      await navigator.storage?.persist?.();
    } catch {
      // Persistence is a hint; unlimitedStorage still applies.
    }
    // A badge set before a worker restart is otherwise left behind.
    try {
      await browser.action.setBadgeText({ text: "" });
    } catch {
      // Decorative only.
    }
    await repairOpenFeedTabsOncePerSession();
  })();

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Content scripts identify themselves with the extension id. Firefox has
    // historically been inconsistent here, so only reject a *different*
    // extension; web pages cannot reach runtime.onMessage at all.
    if (!sender || (sender.id && sender.id !== browser.runtime.id)) {
      sendResponse(null);
      return false;
    }
    void handleMessage(message as AfterseeMessage, sender)
      .then((response) => sendResponse(response))
      .catch((error) => {
        console.error("[aftersee] message handler failed", error);
        sendResponse(null);
      });
    return true;
  });

  browser.runtime.onInstalled.addListener((details) => {
    void (async () => {
      const settings = await ensureSettings();
      await ensureAlarms();
      await ensureSnapshotRefererRule();

      await rebuildContextMenus();

      // The page the browser opens after Aftersee is removed. Registered on
      // updates and reloads too, so the setting cannot go missing.
      await registerUninstallSurvey((url) => browser.runtime.setUninstallURL(url));

      if (details.reason === "install" || !settings.onboardingDone) {
        await browser.tabs.create({ url: browser.runtime.getURL("/welcome.html") });
      }
      scheduleFeedRepair();
    })();
  });

  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[LOCALE_STORAGE_KEY]) void rebuildContextMenus();
    // Consent / a platform switch can make an already-open tab eligible even
    // though it was deliberately skipped while disabled.
    if (changes[SETTINGS_STORAGE_KEY]) scheduleFeedRepair();
  });

  browser.runtime.onStartup.addListener(() => {
    scheduleFeedRepair();
  });

  browser.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.status === "complete") void attachTabIfNeeded(tab);
  });

  browser.tabs.onActivated.addListener(({ tabId }) => {
    void broadcastAttention();
    void browser.tabs
      .get(tabId)
      .then((tab) => attachTabIfNeeded(tab))
      .catch(() => undefined);
  });

  browser.windows?.onFocusChanged?.addListener(() => {
    void broadcastAttention();
  });

  contextMenus?.onClicked.addListener((info, tab) => {
    void (async () => {
      if (!tab?.id) return;
      if (info.menuItemId === "aftersee-save") {
        if (!(await requireConsent())) return;
        await browser.tabs.sendMessage(tab.id, { type: "capture/selection" }).catch(() => openLibrary());
        return;
      }
      if (info.menuItemId === "aftersee-save-page") {
        if (!(await requireConsent())) return;
        await savePage(tab.id);
      }
    })();
  });

  commands?.onCommand.addListener((command) => {
    if (command === "open-library") {
      void openLibrary();
      return;
    }
    if (command === "save-page") {
      void browser.tabs
        .query({ active: true, currentWindow: true })
        .then(async (tabs) => {
          const tabId = tabs[0]?.id;
          if (tabId && (await requireConsent())) return savePage(tabId);
          return null;
        })
        .catch(() => undefined);
    }
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RETENTION_ALARM) void runRetention();
  });

  // Runs at most twice a day, so a long gap still gets cleaned up.
  void maybeRunMaintenance();
});
