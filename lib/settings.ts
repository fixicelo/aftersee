import { browser } from "wxt/browser";
import type { Platform, Surface } from "./types";

export type ThemeMode = "system" | "light" | "dark";

export interface Settings {
  /** Master switch, mirrored in the popup. */
  enabled: boolean;
  platforms: Record<Platform, boolean>;
  /**
   * Per-platform page-context switches. Missing means capture; the master
   * switch and the platform switch still win. This UI is hidden for now.
   */
  surfaces: Partial<Record<Platform, Partial<Record<Surface, boolean>>>>;
  /** How long a card must be 50% visible before it counts as "seen". */
  dwellMs: number;
  /** 0 keeps everything forever. */
  retentionDays: number;
  /** Keep a record of author/profile pages you open, with time spent. */
  recordProfiles: boolean;
  /** Store small locally-captured video frame snapshots as offline fallback. */
  mediaSnapshots: boolean;
  /** Total local snapshot budget; older, unread snapshots are evicted first. */
  mediaBudgetMb: number;
  theme: ThemeMode;
  debug: boolean;
  onboardingDone: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  platforms: {
    facebook: true,
    instagram: true,
    threads: true,
    x: true,
    xiaohongshu: true,
    reddit: true,
    hackernews: true,
    substack: true,
    bluesky: true,
    youtube: true,
    weibo: true,
    zhihu: true,
    douyin: true,
    web: false,
  },
  surfaces: {},
  dwellMs: 600,
  retentionDays: 0,
  recordProfiles: true,
  mediaSnapshots: true,
  mediaBudgetMb: 512,
  theme: "system",
  debug: false,
  onboardingDone: false,
};

export const MEDIA_BUDGET_MIN_MB = 16;
export const MEDIA_BUDGET_MAX_MB = 4096;

/** Passive capture requires an explicit choice in the welcome flow. */
export function hasCaptureConsent(settings: Pick<Settings, "onboardingDone"> | null | undefined): boolean {
  return settings?.onboardingDone === true;
}

export const SETTINGS_STORAGE_KEY = "settings";
const KEY = SETTINGS_STORAGE_KEY;

let settingsChain: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = settingsChain.then(task, task);
  settingsChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(KEY);
  return mergeSettings(stored[KEY] as Partial<Settings> | undefined);
}

export function mergeSettings(stored?: Partial<Settings>): Settings {
  if (!stored) return { ...DEFAULT_SETTINGS, platforms: { ...DEFAULT_SETTINGS.platforms } };
  const rawBudget = Number(stored.mediaBudgetMb);
  const mediaBudgetMb = Number.isFinite(rawBudget)
    ? Math.min(MEDIA_BUDGET_MAX_MB, Math.max(MEDIA_BUDGET_MIN_MB, Math.round(rawBudget)))
    : DEFAULT_SETTINGS.mediaBudgetMb;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    mediaSnapshots: stored.mediaSnapshots !== false,
    mediaBudgetMb,
    platforms: { ...DEFAULT_SETTINGS.platforms, ...(stored.platforms ?? {}) },
    surfaces: mergeSurfaces({}, stored.surfaces ?? {}),
  };
}

export function mergeSurfaces(
  base: Settings["surfaces"],
  patch: Settings["surfaces"] = {},
): Settings["surfaces"] {
  const next: Settings["surfaces"] = { ...base };
  for (const platform of Object.keys(patch) as Platform[]) {
    next[platform] = { ...(base[platform] ?? {}), ...(patch[platform] ?? {}) };
  }
  return next;
}

/** Missing entry = on. The platform switch and master switch are checked by callers. */
export function isSurfaceEnabled(
  settings: Pick<Settings, "platforms" | "surfaces">,
  platform: Platform,
  surface: Surface,
): boolean {
  return settings.platforms[platform] === true && settings.surfaces[platform]?.[surface] !== false;
}

export function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  return serialize(async () => {
    const current = await getSettings();
    const next: Settings = {
      ...current,
      ...patch,
      platforms: { ...current.platforms, ...(patch.platforms ?? {}) },
      surfaces: mergeSurfaces(current.surfaces, patch.surfaces),
    };
    await browser.storage.local.set({ [KEY]: next });
    return next;
  });
}

export function onSettingsChanged(callback: (settings: Settings) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== "local" || !changes[KEY]) return;
    callback(mergeSettings(changes[KEY].newValue as Partial<Settings> | undefined));
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export async function ensureSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(KEY);
  if (!stored[KEY]) {
    await browser.storage.local.set({ [KEY]: DEFAULT_SETTINGS });
    return { ...DEFAULT_SETTINGS, platforms: { ...DEFAULT_SETTINGS.platforms } };
  }
  return mergeSettings(stored[KEY] as Partial<Settings>);
}
