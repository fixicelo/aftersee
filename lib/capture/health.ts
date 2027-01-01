import { PLATFORMS } from "../platforms";
import { timeAgo, type AgoLocale } from "../time";
import type { Platform } from "../types";
import type { MessageKey, TranslateVars } from "../i18n";
import type { CaptureCoverage } from "./coverage";
import type {
  ItemDiscoveryCoverage,
  ItemDiscoveryDiagnostic,
  ItemDiscoveryStrategy,
} from "./adapter";

/**
 * Capture health — "is the net still casting?" — kept deliberately small and
 * pure so the popup, the content-script engine and the tests all agree on the
 * same numbers. Nothing here touches the DOM, storage or the network.
 *
 * The map is persisted by `lib/capture/engine.ts` under `captureHealth` in
 * `chrome.storage.local`; one object write per flushed batch, never per post.
 */
export const CAPTURE_HEALTH_KEY = "captureHealth";

/** The local calendar day, e.g. "<YYYY-MM-DD>". Local, not UTC: users think in days. */
export function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Which parts of a card the extractor could actually read. */
export interface CaptureFields {
  author: boolean;
  text: boolean;
  media: boolean;
  url: boolean;
  quoted: boolean;
}

/** Upper bounds for the discovery diagnostic persisted in health. */
export const DISCOVERY_REASONS_MAX = 8;
export const DISCOVERY_REASON_LENGTH = 80;

const DISCOVERY_STRATEGIES: readonly ItemDiscoveryStrategy[] = ["structured", "mixed", "fallback", "none"];

/**
 * What the last content-script self-test observed about item discovery,
 * keyed by platform and overwritten on every test. It is deliberately tiny
 * (no DOM, no card rows) so it can share the one-per-platform health record.
 * `at` is when the self-test ran; without it a stale fallback would warn
 * forever, so entries without a usable timestamp are dropped on read.
 */
export type DiscoveryHealth = ItemDiscoveryDiagnostic & { at: number };

export interface PlatformHealth {
  /** Epoch ms of the most recent successful commit, null when never. */
  lastKeptAt: number | null;
  todayCount: number;
  /** Local day `todayCount` belongs to; rolled over lazily on read. */
  todayDay: string;
  totalKept: number;
  /** Last extraction/commit error, capped for storage. */
  lastError?: string | null;
  lastFields?: CaptureFields | null;
  /** Local day the one-per-day "Kept" toast was shown. */
  toastedDay?: string;
  /**
   * Last self-test's item-discovery result (absent until a page has been
   * checked). Retained across capture batches.
   */
  lastDiscovery?: DiscoveryHealth | null;
}

export type CaptureHealthMap = Partial<Record<Platform, PlatformHealth>>;

export interface HealthBatch {
  /** Posts committed (created + updated) since the last flush. */
  kept: number;
  fields?: CaptureFields | null;
  /** Latest error message; `null` clears it (a successful capture did). */
  error?: string | null;
  /** Mark the platform's toast as shown for this local day. */
  toastedDay?: string;
  /**
   * Latest self-test discovery diagnostic. `null` clears it; undefined leaves
   * the stored value untouched. Does not move the kept counters.
   */
  discovery?: ItemDiscoveryDiagnostic | null;
}

export const DAY_MS = 86_400_000;

export function emptyHealth(day = localDayKey(Date.now())): PlatformHealth {
  return {
    lastKeptAt: null,
    todayCount: 0,
    todayDay: day,
    totalKept: 0,
    lastError: null,
    lastFields: null,
  };
}

function safeCount(value: unknown, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function safeFields(raw: unknown): CaptureFields | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  return {
    author: value.author === true,
    text: value.text === true,
    media: value.media === true,
    url: value.url === true,
    quoted: value.quoted === true,
  };
}

function safeDiscoveryCoverage(raw: unknown): ItemDiscoveryCoverage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (value.status !== "complete" && value.status !== "partial") return undefined;
  return {
    status: value.status,
    structured: safeCount(value.structured),
    fallback: safeCount(value.fallback),
    uncovered: safeCount(value.uncovered),
  };
}

/**
 * Repair a discovery diagnostic that came from storage, another extension
 * context, or a test. Unknown strategies are rejected; reason codes are
 * trimmed and capped, and only the coverage counts (never card rows) survive.
 */
export function sanitizeDiscoveryDiagnostic(raw: unknown): ItemDiscoveryDiagnostic | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const strategy = DISCOVERY_STRATEGIES.find((candidate) => candidate === value.strategy);
  if (!strategy) return null;
  const reasons = Array.isArray(value.reasons)
    ? value.reasons
        .filter((reason): reason is string => typeof reason === "string")
        .map((reason) => reason.slice(0, DISCOVERY_REASON_LENGTH))
        .slice(0, DISCOVERY_REASONS_MAX)
    : [];
  const coverage = safeDiscoveryCoverage(value.coverage);
  return {
    strategy,
    degraded: value.degraded === true,
    reasons,
    ...(coverage ? { coverage } : {}),
  };
}

/** Normalise the persisted form of a discovery diagnostic. */
export function normalizeDiscoveryHealth(raw: unknown): DiscoveryHealth | null {
  const diagnostic = sanitizeDiscoveryDiagnostic(raw);
  if (!diagnostic || !raw || typeof raw !== "object") return null;
  const at = (raw as Record<string, unknown>).at;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return null;
  return { ...diagnostic, at };
}

/** True when the last self-test found a fallback path or missed cards. */
export function discoveryIsDegraded(
  discovery: Pick<DiscoveryHealth, "degraded" | "coverage"> | null | undefined,
): boolean {
  return Boolean(discovery && (discovery.degraded || discovery.coverage?.status === "partial"));
}

/**
 * One-line technical summary for the debug HUD. Deliberately untranslated:
 * the HUD is an English developer inspector, like its other row labels.
 */
export function discoverySummary(discovery: ItemDiscoveryDiagnostic | null | undefined): string {
  if (!discovery) return "—";
  const parts: string[] = [discovery.strategy];
  if (discovery.degraded) parts.push("degraded");
  if (discovery.coverage) {
    parts.push(`${discovery.coverage.status} ${discovery.coverage.uncovered} uncovered`);
  }
  if (discovery.reasons.length > 0) parts.push(discovery.reasons.join(", "));
  return parts.join(" · ");
}

export function normalizeHealthEntry(raw: unknown): PlatformHealth | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const lastDiscovery = normalizeDiscoveryHealth(value.lastDiscovery);
  return {
    lastKeptAt:
      typeof value.lastKeptAt === "number" && Number.isFinite(value.lastKeptAt) && value.lastKeptAt > 0
        ? value.lastKeptAt
        : null,
    todayCount: safeCount(value.todayCount),
    todayDay:
      typeof value.todayDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.todayDay)
        ? value.todayDay
        : localDayKey(Date.now()),
    totalKept: safeCount(value.totalKept),
    lastError: typeof value.lastError === "string" ? value.lastError.slice(0, 200) : null,
    lastFields: safeFields(value.lastFields),
    toastedDay:
      typeof value.toastedDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.toastedDay)
        ? value.toastedDay
        : undefined,
    ...(lastDiscovery ? { lastDiscovery } : {}),
  };
}

/** Storage is attacker-adjacent (a user can edit it), so never trust its shape. */
export function normalizeHealthMap(raw: unknown): CaptureHealthMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const map: CaptureHealthMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(key in PLATFORMS)) continue;
    const entry = normalizeHealthEntry(value);
    if (entry) map[key as Platform] = entry;
  }
  return map;
}

/**
 * Fold one batch into a platform's entry. Day rollover is handled here, so the
 * write path never has to remember to reset counters at midnight.
 */
export function applyHealthBatch(
  current: PlatformHealth | undefined,
  batch: HealthBatch,
  now = Date.now(),
): PlatformHealth {
  const day = localDayKey(now);
  const base = current ?? emptyHealth(day);
  const rolled: PlatformHealth = base.todayDay === day ? base : { ...base, todayCount: 0, todayDay: day };
  const { lastDiscovery: storedDiscovery, ...rolledWithoutDiscovery } = rolled;
  const kept = Math.min(10_000, safeCount(batch.kept));
  const lastError = batch.error !== undefined ? (batch.error ? batch.error.slice(0, 200) : null) : rolled.lastError ?? null;
  let lastDiscovery = storedDiscovery ?? null;
  if (batch.discovery !== undefined) {
    if (batch.discovery === null) {
      lastDiscovery = null;
    } else {
      const next = sanitizeDiscoveryDiagnostic(batch.discovery);
      if (next) lastDiscovery = { ...next, at: now };
    }
  }
  return {
    ...rolledWithoutDiscovery,
    todayCount: rolled.todayCount + kept,
    totalKept: rolled.totalKept + kept,
    lastKeptAt: kept > 0 ? now : rolled.lastKeptAt,
    lastFields: kept > 0 && batch.fields ? batch.fields : rolled.lastFields ?? null,
    lastError,
    toastedDay: batch.toastedDay ?? rolled.toastedDay,
    ...(lastDiscovery ? { lastDiscovery } : {}),
  };
}

/** Read-side rollover: a stale `todayDay` must not leak yesterday's count. */
export function healthSnapshot(entry: PlatformHealth | undefined, now = Date.now()): PlatformHealth | null {
  if (!entry) return null;
  const day = localDayKey(now);
  return entry.todayDay === day ? entry : { ...entry, todayCount: 0, todayDay: day };
}

export function shouldShowFirstCaptureToast(entry: PlatformHealth | undefined, now = Date.now()): boolean {
  return entry?.toastedDay !== localDayKey(now);
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * Compact relative time for the popup, using the shared relative formatter
 * for the newer locales and the existing compact wording for en and zh.
 */
export function formatLastKept(
  lastKeptAt: number | null | undefined,
  now = Date.now(),
  locale: AgoLocale = "en",
): string {
  const zh = locale === "zh-Hant" ? "zh-Hant" : locale === "zh-Hans" ? "zh-Hans" : null;
  const hant = zh === "zh-Hant";
  if (!lastKeptAt || !Number.isFinite(lastKeptAt) || lastKeptAt <= 0) {
    return hant ? "未有記錄" : zh ? "暂无记录" : "never";
  }
  if (!zh && locale !== "en") return timeAgo(lastKeptAt, now, locale);
  const diff = Math.max(0, now - lastKeptAt);
  if (diff < MINUTE_MS) return hant ? "剛剛" : zh ? "刚刚" : "just now";
  const minutes = Math.floor(diff / MINUTE_MS);
  if (diff < HOUR_MS) return hant ? `${minutes} 分鐘前` : zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const startOfDay = (value: number) => {
    const date = new Date(value);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  const dayDiff = Math.max(0, Math.round((startOfDay(now) - startOfDay(lastKeptAt)) / DAY_MS));
  const hours = Math.floor(diff / HOUR_MS);
  if (dayDiff === 0) return hant ? `${hours} 小時前` : zh ? `${hours} 小时前` : `${hours}h ago`;
  if (dayDiff === 1) return zh ? "昨天" : "yesterday";
  if (dayDiff < 7) return zh ? `${dayDiff} 天前` : `${dayDiff} days ago`;
  return new Date(lastKeptAt).toLocaleDateString(zh ?? undefined, { month: "short", day: "numeric" });
}

export interface HealthWarningInput {
  enabled: boolean;
  entry?: PlatformHealth | null;
  /** Last time the user opened this platform, from capture/visit tracking. */
  lastVisitAt?: number | null;
  now?: number;
}

export interface HealthWarning {
  kind: "never" | "stale";
  message: string;
  /** Translation key for `message`, so the popup can follow the app locale. */
  messageKey: MessageKey;
}

/**
 * A platform can be enabled and still keep nothing: the usual culprits are a
 * paused master switch (handled elsewhere), a logged-out tab, or selector
 * drift after a site redesign. Warn only when there is evidence the user was
 * there — otherwise a fresh install would show thirteen red dots.
 *
 * When visit tracking is unavailable (the resume card can be turned off) we
 * fall back to "had captures before, but none in the last 24h".
 */
export function healthWarning(input: HealthWarningInput): HealthWarning | null {
  const now = input.now ?? Date.now();
  if (!input.enabled) return null;
  const entry = healthSnapshot(input.entry ?? undefined, now);
  const lastKeptAt = entry?.lastKeptAt ?? null;
  if (lastKeptAt !== null && now - lastKeptAt < DAY_MS) return null;
  const visitedAt =
    typeof input.lastVisitAt === "number" && Number.isFinite(input.lastVisitAt) && input.lastVisitAt > 0
      ? input.lastVisitAt
      : null;
  if (visitedAt !== null) {
    if (lastKeptAt === null) {
      return {
        kind: "never",
        message: "You visited this platform but nothing has been kept yet.",
        messageKey: "capture.health.warnNever",
      };
    }
    if (visitedAt > lastKeptAt) {
      return {
        kind: "stale",
        message: "Nothing kept here in the last 24 hours.",
        messageKey: "capture.health.warnStale",
      };
    }
    return null;
  }
  if (lastKeptAt !== null && now - lastKeptAt >= DAY_MS) {
    return {
      kind: "stale",
      message: "Nothing kept here in the last 24 hours.",
      messageKey: "capture.health.warnStale",
    };
  }
  return null;
}

/** Map a draft's readable parts onto the self-test field flags. */
export function fieldsFromDraft(draft: {
  author?: { name?: string } | null;
  text?: string | null;
  media?: unknown[] | null;
  url?: string | null;
  shareUrl?: string | null;
  quoted?: unknown;
}): CaptureFields {
  return {
    author: Boolean(draft.author?.name && draft.author.name !== "Unknown"),
    text: Boolean(draft.text && draft.text.trim().length > 0),
    media: Array.isArray(draft.media) && draft.media.length > 0,
    url: Boolean(draft.url || draft.shareUrl),
    quoted: Boolean(draft.quoted),
  };
}

export interface CaptureSelfTest {
  ok: boolean;
  /** Platform resolved for the tab; null when the page is not a watched feed. */
  platform: Platform | null;
  code: "ok" | "unrecognised" | "not-injected" | "no-items" | "no-draft" | "error";
  /** One-line diagnosis, e.g. "Adapter matched · 2 posts visible above the fold." */
  reason: string;
  /** Translation key for `reason`; the English `reason` stays for logs. */
  reasonKey?: MessageKey;
  /** Interpolation values for `reasonKey`. */
  reasonVars?: TranslateVars;
  /** Fields the first post is missing, when `reasonKey` is the missing-fields message. */
  missingFields?: Array<"author" | "text" | "link">;
  fields: CaptureFields | null;
  itemsInDom: number;
  itemsInViewport: number;
  surface?: string;
  /**
   * Field-by-field report for every matched card, not just the first
   * extractable one. Populated by live self-tests; absent in older replies.
   */
  coverage?: CaptureCoverage;
  /**
   * How item discovery reached its cards on this self-test: `mixed`/`fallback`
   * means a fallback path was needed, and `coverage.status === "partial"`
   * means some cards were visible only to the fallback path. Absent in
   * older replies and for adapters without `discoverItems`.
   */
  discovery?: ItemDiscoveryDiagnostic;
  /**
   * Slow enrichment passes still in flight for this page (an Instagram embed
   * fetch for a tile's author/caption, a video poster...). A record can look
   * incomplete for a few seconds after capture while this is above zero.
   * Absent in older replies.
   */
  pendingEnrichment?: number;
}

export interface CaptureHealthResponse {
  health: CaptureHealthMap;
  /** Platforms the user has switched on (auto-capture feeds only). */
  enabled: Platform[];
  /** Last platform page visit, from the resume-card tracking. */
  visits: Partial<Record<Platform, number>>;
  now: number;
}
