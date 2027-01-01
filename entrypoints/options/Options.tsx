import { useEffect, useRef, useState, type CSSProperties } from "react";
import { browser } from "wxt/browser";
import { libraryHashFor } from "@/lib/library-route";
import {
  clearArchive,
  countByPlatform,
  countPosts,
  evict,
  getAllMeta,
  getAllPosts,
  getAllProfiles,
  getCollections,
  getSavedSearches,
  importCollections,
  importMeta,
  importPosts,
  importProfiles,
  importSavedSearches,
  repairArchive,
} from "@/lib/db";
import {
  archiveJsonBlob,
  archiveMarkdownBlob,
  archiveToJson,
  buildEverythingZip,
  downloadBlob,
  exportFilename,
  parseArchiveFile,
} from "@/lib/export";
import {
  backupFileName,
  decryptBackupToText,
  encryptBackup,
  isEncryptedBackup,
  passphraseProblem,
  passphraseStrength,
} from "@/lib/backup";
import { prepareImport } from "@/lib/import";
import { hasImportTrim, type ImportTrimReport } from "@/lib/validate";
import { requestPersistentStorage } from "@/lib/maintenance";
import {
  getSettings,
  MEDIA_BUDGET_MAX_MB,
  MEDIA_BUDGET_MIN_MB,
  updateSettings,
  type Settings,
} from "@/lib/settings";
import {
  CAPTURE_HEALTH_KEY,
  normalizeHealthMap,
  type CaptureHealthMap,
} from "@/lib/capture/health";
import { DiscoveryHealth } from "./DiscoveryHealth";
import { AUTO_PLATFORMS, PLATFORMS, platformLabel, readableInk, type AutoPlatform } from "@/lib/platforms";
import { SURFACES_BY_PLATFORM } from "@/lib/surfaces";
import type { Surface } from "@/lib/types";
import { formatBytes, formatCount } from "@/lib/time";
import { LOCALES, LOCALE_LABELS, useLocale, type Locale, type MessageKey } from "@/lib/i18n";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  DownloadIcon,
  EyeIcon,
  InfoIcon,
  LockIcon,
  TimelineIcon,
  TrashIcon,
  UploadIcon,
} from "@/lib/ui/icons";

function Toggle({
  checked,
  onChange,
  disabled,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label: string;
  hint?: string;
}) {
  return (
    <div className={`setting-row${disabled ? " is-disabled" : ""}`}>
      <div className="setting-text">
        <span className="setting-label">{label}</span>
        {hint ? <span className="setting-hint">{hint}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={`switch${checked ? " is-on" : ""}`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

export default function Options() {
  const { locale, t, setLocale } = useLocale();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [posts, setPosts] = useState(0);
  const [platformCounts, setPlatformCounts] = useState<Record<string, number> | null>(null);
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const [estimateUnavailable, setEstimateUnavailable] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // Kept in state, not just in the 2.6s toast: a trimmed import is not a
  // faithful copy of the archive and that should stay visible on the page.
  const [trimmed, setTrimmed] = useState<ImportTrimReport | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [budgetMb, setBudgetMb] = useState(512);
  const [busy, setBusy] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [pending, setPending] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  // Read-only view of the health the content script actually persisted. It is
  // refreshed on mount only; a self-test writes it for the next visit here.
  const [health, setHealth] = useState<CaptureHealthMap | null>(null);
  // Hidden for now: the per-page-type switches appear only after five quick
  // clicks on the version number in the footer.
  const [surfaceUnlocked, setSurfaceUnlocked] = useState(false);
  const surfaceUnlockRef = useRef({ count: 0, at: 0 });
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exportInFlight = useRef(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const clearTriggerRef = useRef<HTMLButtonElement>(null);

  const notify = (message: string, duration = 2_600) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), duration);
  };

  const trimFieldsLabel = (report: ImportTrimReport) => {
    const fields: string[] = [];
    if (report.text > 0) fields.push(t("options.trimText"));
    if (report.description > 0) fields.push(t("options.trimDescription"));
    if (report.sourceText > 0) fields.push(t("options.trimSourceText"));
    if (report.media > 0) fields.push(t("options.trimMedia"));
    if (report.tags > 0) fields.push(t("options.trimTags"));
    if (report.adSignals > 0) fields.push(t("options.trimAdSignals"));
    if (report.quotedText > 0) fields.push(t("options.trimQuotedText"));
    if (report.quotedMedia > 0) fields.push(t("options.trimQuotedMedia"));
    return fields.join(", ");
  };

  const refreshStorage = async () => {
    try {
      setPosts(await countPosts());
    } catch {
      // Leave the last known count in place; the rest of the panel still works.
    }
    try {
      setPlatformCounts(await countByPlatform());
    } catch {
      setPlatformCounts(null);
    }
    try {
      const result = await navigator.storage.estimate();
      setEstimate({ usage: result.usage ?? 0, quota: result.quota ?? 0 });
      setEstimateUnavailable(false);
    } catch {
      setEstimate(null);
      setEstimateUnavailable(true);
    }
    try {
      setPersisted((await navigator.storage.persisted?.()) ?? null);
    } catch {
      setPersisted(null);
    }
  };

  useEffect(() => {
    void (async () => {
      const next = await getSettings();
      setBudgetMb(next.mediaBudgetMb);
      await refreshStorage();
      setSettings(next);
      setStorageReady(true);
    })();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const stored = await browser.storage.local.get(CAPTURE_HEALTH_KEY);
        if (!cancelled) setHealth(normalizeHealthMap(stored?.[CAPTURE_HEALTH_KEY]));
      } catch {
        if (!cancelled) setHealth(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    document.title = t("meta.optionsTitle");
  }, [t]);

  // The clear-archive dialog: Esc closes, focus starts on cancel, Tab stays
  // inside the dialog, and focus returns to the trigger when it closes.
  useEffect(() => {
    if (!confirmClear) return;
    const previous =
      clearTriggerRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    cancelRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setConfirmClear(false);
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, [confirmClear]);

  const save = async (patch: Partial<Settings>) => {
    const next = await updateSettings(patch);
    setSettings(next);
    return next;
  };

  const saveBudget = async () => {
    const clamped = Math.min(
      MEDIA_BUDGET_MAX_MB,
      Math.max(MEDIA_BUDGET_MIN_MB, Math.round(Number(budgetMb) || 0)),
    );
    const next = await save({ mediaBudgetMb: clamped });
    setBudgetMb(next.mediaBudgetMb);
    // Lowering the budget should free space now, not only on the next capture.
    await evict({ budgetBytes: next.mediaBudgetMb * 1024 * 1024 }).catch(() => undefined);
    await refreshStorage();
  };

  const runCleanup = async () => {
    if (!settings || settings.retentionDays === 0 || cleaning) return;
    setCleaning(true);
    try {
      const result = (await browser.runtime.sendMessage({ type: "retention/run" })) as
        | { ok?: boolean; removed?: number }
        | null;
      const removed = result?.removed ?? 0;
      notify(
        removed === 0
          ? t("options.toastNothingOld")
          : t("options.toastRemoved", { count: formatCount(removed) }),
      );
      await refreshStorage();
    } catch {
      notify(t("options.toastCleanupFailed"));
    } finally {
      setCleaning(false);
    }
  };

  const sidecars = async () => {
    const [profiles, collections, savedSearches, meta] = await Promise.all([
      getAllProfiles(),
      getCollections(),
      getSavedSearches(),
      getAllMeta(),
    ]);
    return { profiles, collections, savedSearches, meta };
  };

  const exportAll = async (format: "json" | "markdown" | "zip") => {
    // The Big exports are memory-heavy; a double-click must not start two
    // archives at once. The ref closes the gap before React re-renders the
    // disabled buttons; state disables the other actions while one is running.
    if (busy || exportInFlight.current) return;
    exportInFlight.current = true;
    setBusy(true);
    try {
      const all = await getAllPosts();
      if (all.length === 0) {
        notify(t("options.toastNothingToExport"));
        return;
      }
      if (format === "zip") {
        const extras = await sidecars();
        const blob = await buildEverythingZip({ posts: all, ...extras });
        downloadBlob(exportFilename("aftersee-everything", "zip"), blob);
      } else if (format === "json") {
        // Same JSON as archiveToJson, but built from Blob parts: no giant
        // joined string and no second full-size UTF-8 copy for the download.
        const extras = await sidecars();
        downloadBlob(exportFilename("aftersee-archive", "json"), archiveJsonBlob(all, extras));
      } else {
        // Whole-library export: no scope label, so no English leaks into the file.
        downloadBlob(exportFilename("aftersee-archive", "md"), archiveMarkdownBlob(all));
      }
      notify(t("options.toastExported", { count: formatCount(all.length) }));
    } catch (error) {
      notify(error instanceof Error ? error.message : t("options.toastExportFailed"));
    } finally {
      exportInFlight.current = false;
      setBusy(false);
    }
  };

  /** Import a v2 archive (posts + sidecars + local meta state). */
  const importArchiveText = async (text: string) => {
    const archive = parseArchiveFile(text);
    const posts = await importPosts(archive.posts);
    const [profiles, collections, searches] = await Promise.all([
      importProfiles(archive.profiles),
      importCollections(archive.collections),
      importSavedSearches(archive.savedSearches),
      importMeta(archive.meta),
    ]);
    const trimmedFields = hasImportTrim(posts.trimmed) ? trimFieldsLabel(posts.trimmed) : "";
    setTrimmed(hasImportTrim(posts.trimmed) ? posts.trimmed : null);
    const summary = t("options.toastImportedFull", {
      created: posts.created,
      updated: posts.updated,
      profiles: profiles.created + profiles.updated,
      collections: collections.created + collections.updated,
      searches: searches.created + searches.updated,
    });
    notify(
      trimmedFields ? `${summary} ${t("options.toastTrimmed", { fields: trimmedFields })}` : summary,
      trimmedFields ? 6_000 : undefined,
    );
    await refreshStorage();
  };

  const handleFile = async (file: File) => {
    if (file.size > 50 * 1024 * 1024) {
      notify(t("options.toastFileTooBig"));
      return;
    }
    setTrimmed(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (isEncryptedBackup(bytes)) {
        setPassphrase("");
        setPending({ name: file.name, bytes });
        return;
      }
      await importArchiveText(await prepareImport(file.name, bytes));
    } catch (error) {
      // parseArchiveFile owns the detailed diagnostic; it is shown verbatim.
      notify(error instanceof Error ? error.message : t("options.toastImportFailed"));
    }
  };

  const unlockBackup = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      await importArchiveText(await decryptBackupToText(pending.bytes, passphrase));
      setPending(null);
      setPassphrase("");
    } catch (error) {
      notify(error instanceof Error ? error.message : t("options.toastImportFailed"));
    } finally {
      setBusy(false);
    }
  };

  const downloadEncrypted = async () => {
    if (busy) return;
    const problem = passphraseProblem(passphrase);
    if (problem) {
      notify(problem);
      return;
    }
    setBusy(true);
    try {
      const all = await getAllPosts();
      const json = archiveToJson(all, await sidecars());
      const bytes = await encryptBackup(json, passphrase);
      downloadBlob(backupFileName(), new Blob([bytes as unknown as BlobPart], { type: "application/octet-stream" }));
      notify(t("options.toastBackupReady"));
    } catch (error) {
      notify(error instanceof Error ? error.message : t("options.toastBackupFailed"));
    } finally {
      setBusy(false);
    }
  };

  const runRepair = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const report = await repairArchive();
      const changed = report.postsUpdated + report.profilesUpdated + report.collectionEntriesRemoved;
      notify(
        changed > 0
          ? t("options.repairDone", {
              posts: report.postsUpdated,
              profiles: report.profilesUpdated,
              entries: report.collectionEntriesRemoved,
            })
          : t("options.repairNothing"),
      );
      await refreshStorage();
    } catch (error) {
      notify(error instanceof Error ? error.message : t("options.toastRepairFailed"));
    } finally {
      setBusy(false);
    }
  };

  const askPersist = async () => {
    const granted = await requestPersistentStorage();
    setPersisted(granted);
    notify(granted ? t("options.persistGranted") : t("options.persistDenied"));
  };

  const clearEverything = async () => {
    await clearArchive();
    // Capture health lives in browser storage rather than IndexedDB; without
    // this the popup kept reporting yesterday's counts after a full clear.
    await browser.storage.local.remove("captureHealth");
    setConfirmClear(false);
    setTrimmed(null);
    await refreshStorage();
    notify(t("options.toastCleared"));
  };

  if (!settings || !storageReady) {
    return (
      <div className="options-page" aria-busy="true">
        <div className="opt-skeleton" role="status">
          <span className="sr-only">{t("options.loadingSettings")}</span>
          <div className="sk-top" aria-hidden="true">
            <span className="sk-block sk-pill" />
            <span className="sk-block sk-pill sk-pill--right" />
          </div>
          <div aria-hidden="true">
            <span className="sk-block sk-title" />
            <span className="sk-block sk-sub" />
          </div>
          <div className="sk-panel" aria-hidden="true">
            <div className="sk-row">
              <span className="sk-block sk-h2" />
              <span className="sk-block sk-switch" />
            </div>
            <span className="sk-block sk-body" />
            <span className="sk-block sk-body sk-body--short" />
          </div>
          <div className="sk-panel sk-panel--quiet" aria-hidden="true">
            <span className="sk-block sk-h2" />
            <span className="sk-block sk-body sk-body--short" />
          </div>
          <div className="sk-panel sk-panel--quiet" aria-hidden="true">
            <span className="sk-block sk-h2" />
            <span className="sk-block sk-body sk-body--short" />
          </div>
        </div>
      </div>
    );
  }

  const quota = estimate?.quota ?? 0;
  const usage = estimate?.usage ?? 0;
  const usagePercent = quota > 0 ? Math.min(100, Math.round((usage / quota) * 100)) : 0;
  const activePlatforms = AUTO_PLATFORMS.filter((platform) => settings.platforms[platform]).length;
  const dwellSeconds = (settings.dwellMs / 1000).toFixed(1);
  const retentionLabel = (days: number) =>
    days === 30 ? t("options.days30") : days === 90 ? t("options.days90") : days === 365 ? t("options.year1") : t("options.forever");
  const statusRetention =
    settings.retentionDays === 0
      ? t("options.statusForever")
      : t("options.statusRetention", { retention: retentionLabel(settings.retentionDays) });
  const usageLabel = estimateUnavailable
    ? t("options.estimateUnavailable")
    : t("options.usage", {
        usage: formatBytes(usage),
        quota: quota ? formatBytes(quota) : t("options.unlimited"),
      });
  const storageAria = estimateUnavailable
    ? t("options.estimateUnavailable")
    : t("options.quotaAria", { percent: usagePercent });
  const setAllPlatforms = (value: boolean) => {
    const platforms = { ...settings.platforms };
    for (const platform of AUTO_PLATFORMS) platforms[platform] = value;
    void save({ platforms });
  };

  const setPlatformSurface = (platform: AutoPlatform, surface: Surface, value: boolean) => {
    // Send only the one switch: updateSettings merges it onto the stored map,
    // so two quick clicks cannot overwrite each other with a stale snapshot.
    void save({ surfaces: { [platform]: { [surface]: value } } });
  };

  const setPlatformSurfaces = (platform: AutoPlatform, value: boolean) => {
    const next = { ...(settings.surfaces[platform] ?? {}) };
    for (const surface of SURFACES_BY_PLATFORM[platform]) next[surface] = value;
    void save({ surfaces: { [platform]: next } });
  };

  const unlockSurfaces = () => {
    const now = Date.now();
    const state =
      now - surfaceUnlockRef.current.at > 1500 ? { count: 0, at: now } : surfaceUnlockRef.current;
    state.count += 1;
    state.at = now;
    surfaceUnlockRef.current = state;
    if (state.count >= 5 && !surfaceUnlocked) {
      setSurfaceUnlocked(true);
      advancedRef.current?.setAttribute("open", "");
      requestAnimationFrame(() => advancedRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
    }
  };

  return (
    <div className="options-page">
      <header className="opt-header" inert={confirmClear || undefined}>
        <div className="opt-header-inner">
          <a
            className="btn btn-ghost btn-sm opt-back"
            href={browser.runtime.getURL("/library.html") + libraryHashFor()}
            target="_blank"
            rel="noreferrer"
          >
            <ArrowLeftIcon aria-hidden="true" /> {t("options.library")}
          </a>
          <div className="opt-lang">
            <span className="opt-lang-label" aria-hidden="true">
              {t("options.language")}
            </span>
            <select
              className="input opt-select opt-select--lang ui-select"
              value={locale}
              onChange={(event) => void setLocale(event.target.value as Locale)}
              aria-label={t("options.language")}
            >
              {LOCALES.map((option) => (
                <option key={option} value={option}>
                  {LOCALE_LABELS[option]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      <main className="opt-container" inert={confirmClear || undefined}>
        <section className="opt-intro">
          <h1 className="opt-title">{t("options.settings")}</h1>
          <p className="opt-status">
            <span>{t("options.statusPosts", { count: formatCount(posts) })}</span>
            <span aria-hidden="true"> · </span>
            <span>{t("options.statusPlatforms", { active: activePlatforms, total: AUTO_PLATFORMS.length })}</span>
            <span aria-hidden="true"> · </span>
            <span>{statusRetention}</span>
          </p>
        </section>

        {!settings.onboardingDone ? (
          <section className="opt-setup-banner" role="status">
            <p>{t("options.setupNeeded")}</p>
            <a
              className="btn btn-primary btn-sm"
              href={browser.runtime.getURL("/welcome.html")}
              target="_blank"
              rel="noreferrer"
            >
              {t("options.finishSetup")}
            </a>
          </section>
        ) : null}

        <section className="panel opt-section opt-capture" aria-labelledby="opt-capture-title">
          <div className="opt-capture-main">
            <div className="opt-capture-copy">
              <h2 id="opt-capture-title">
                <span className="opt-h-icon" aria-hidden="true">
                  <EyeIcon />
                </span>
                {t("options.captureTitle")}
              </h2>
              <p>{t("options.captureLead", { seconds: dwellSeconds })}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.enabled}
              aria-label={t("options.captureToggle")}
              className={`switch switch--lg${settings.enabled ? " is-on" : ""}`}
              onClick={() => void save({ enabled: !settings.enabled })}
            >
              <span className="switch-thumb" />
            </button>
          </div>
          <details ref={advancedRef} className="opt-details opt-adv">
              <summary>
              <span>{t("options.advanced")}</span>
              <span className="opt-summary-meta">
                {t("options.statusPlatforms", { active: activePlatforms, total: AUTO_PLATFORMS.length })}
              </span>
              <ChevronDownIcon className="opt-chevron" aria-hidden="true" />
            </summary>
            <div className="opt-details-body opt-adv-body">
              <div>
                <div className="opt-field-head">
                  <span className="opt-field-label">{t("options.platforms")}</span>
                  <span className="opt-field-count">
                    {activePlatforms} / {AUTO_PLATFORMS.length}
                  </span>
                  <span className="opt-links">
                    <button
                      type="button"
                      className="link-btn opt-link"
                      onClick={() => setAllPlatforms(true)}
                      disabled={!settings.enabled || activePlatforms === AUTO_PLATFORMS.length}
                    >
                      {t("options.selectAll")}
                    </button>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="link-btn opt-link"
                      onClick={() => setAllPlatforms(false)}
                      disabled={!settings.enabled || activePlatforms === 0}
                    >
                      {t("options.clearPlatforms")}
                    </button>
                  </span>
                </div>
                <div className="opt-platform-grid" role="group" aria-label={t("options.platforms")}>
                  {AUTO_PLATFORMS.map((platform) => {
                    const active = settings.platforms[platform];
                    const count = platformCounts?.[platform];
                    const countLabel = count === undefined ? "—" : formatCount(count);
                    const tint = PLATFORMS[platform].tint;
                    return (
                      <button
                        key={platform}
                        type="button"
                        className={`chip opt-platform${active ? " is-on" : ""}`}
                        aria-pressed={active}
                        aria-label={`${platformLabel(platform)} · ${
                          count === undefined ? "—" : t("options.posts", { count: countLabel })
                        }`}
                        disabled={!settings.enabled}
                        onClick={() => void save({ platforms: { ...settings.platforms, [platform]: !active } })}
                        style={
                          {
                            "--platform-tint": tint,
                            "--platform-ink": readableInk(tint),
                          } as CSSProperties
                        }
                      >
                        <span className="dot" aria-hidden="true" />
                        <span className="opt-platform-name">{platformLabel(platform)}</span>
                        <span className="opt-platform-count" aria-hidden="true">
                          {countLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="opt-field-hint">{t("options.platformsHint")}</p>
                {surfaceUnlocked ? (
                  <div className="opt-surfaces">
                    <p className="opt-field-hint">{t("options.surfacesHint")}</p>
                    {AUTO_PLATFORMS.map((platform) => {
                      const list = SURFACES_BY_PLATFORM[platform];
                      const prefs = settings.surfaces[platform] ?? {};
                      const on = list.filter((surface) => prefs[surface] !== false).length;
                      const platformOn = settings.enabled && settings.platforms[platform];
                      return (
                        <div className="opt-surface-group" key={platform}>
                          <div className="opt-surface-head">
                            <span className="opt-field-label">{platformLabel(platform)}</span>
                            <span className="opt-field-count">
                              {t("options.surfacesCount", { on, total: list.length })}
                            </span>
                            <span className="opt-links">
                              <button
                                type="button"
                                className="link-btn opt-link"
                                disabled={!platformOn || on === list.length}
                                onClick={() => setPlatformSurfaces(platform, true)}
                              >
                                {t("options.surfacesAll")}
                              </button>
                              <span aria-hidden="true">·</span>
                              <button
                                type="button"
                                className="link-btn opt-link"
                                disabled={!platformOn || on === 0}
                                onClick={() => setPlatformSurfaces(platform, false)}
                              >
                                {t("options.surfacesNone")}
                              </button>
                            </span>
                          </div>
                          <div
                            className="opt-platform-grid"
                            role="group"
                            aria-label={`${platformLabel(platform)} · ${t("options.surfacesTitle")}`}
                          >
                            {list.map((surface) => {
                              const onSurface = prefs[surface] !== false;
                              return (
                                <button
                                  key={surface}
                                  type="button"
                                  className={`chip opt-surface opt-platform`}
                                  aria-pressed={onSurface}
                                  disabled={!platformOn}
                                  onClick={() => setPlatformSurface(platform, surface, !onSurface)}
                                >
                                  <span className="dot" aria-hidden="true" />
                                  {t(`library.surface.${surface}` as MessageKey)}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>

              <div className="opt-toggles">
                <Toggle
                  checked={settings.recordProfiles}
                  onChange={(value) => void save({ recordProfiles: value })}
                  disabled={!settings.enabled}
                  label={t("options.profilesTitle")}
                  hint={t("options.profilesHint")}
                />
                <Toggle
                  checked={settings.mediaSnapshots}
                  onChange={(value) => void save({ mediaSnapshots: value })}
                  disabled={!settings.enabled}
                  label={t("options.snapshotsTitle")}
                  hint={t("options.snapshotsHint")}
                />
                <Toggle
                  checked={settings.debug}
                  onChange={(value) => void save({ debug: value })}
                  disabled={!settings.enabled}
                  label={t("options.debugTitle")}
                  hint={t("options.debugHint")}
                />
              </div>
              <div className="setting-row">
                <div className="setting-text">
                  <label className="setting-label" htmlFor="opt-media-budget">
                    {t("options.snapshotsBudgetLabel")}
                  </label>
                  <span className="setting-hint">{t("options.snapshotsBudgetHint")}</span>
                </div>
                <span className="opt-budget">
                  <input
                    id="opt-media-budget"
                    className="input opt-budget-input"
                    type="number"
                    min={MEDIA_BUDGET_MIN_MB}
                    max={MEDIA_BUDGET_MAX_MB}
                    step={16}
                    value={budgetMb}
                    disabled={!settings.enabled || !settings.mediaSnapshots}
                    onChange={(event) => setBudgetMb(Number(event.target.value))}
                    onBlur={() => void saveBudget()}
                    onKeyUp={(event) => {
                      if (event.key === "Enter") void saveBudget();
                    }}
                    aria-label={t("options.snapshotsBudgetAria")}
                  />
                  <span className="opt-budget-unit">{t("options.snapshotsUnit")}</span>
                </span>
              </div>
              <DiscoveryHealth health={health} />
            </div>
          </details>
        </section>

        <section className="panel opt-section opt-retention" aria-labelledby="opt-retention-title">
          <div className="opt-section-head">
            <h2 id="opt-retention-title">
              <span className="opt-h-icon" aria-hidden="true">
                <TimelineIcon />
              </span>
              {t("options.retentionHead")}
            </h2>
            <p>{t("options.retentionHint")}</p>
          </div>

          <div className="opt-retention-row">
            <select
              className="input opt-select ui-select"
              value={settings.retentionDays}
              onChange={(event) => void save({ retentionDays: Number(event.target.value) })}
              aria-label={t("options.retentionAria")}
            >
              <option value={0}>{t("options.forever")}</option>
              <option value={30}>{t("options.days30")}</option>
              <option value={90}>{t("options.days90")}</option>
              <option value={365}>{t("options.year1")}</option>
            </select>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void runCleanup()}
              disabled={settings.retentionDays === 0 || cleaning}
            >
              <TrashIcon aria-hidden="true" /> {cleaning ? t("options.cleaning") : t("options.cleanupRun")}
            </button>
          </div>

          <div className="opt-storage-line">
            <span>{usageLabel}</span>
            <span className="opt-storage-device">{t("options.device")}</span>
          </div>
          <div className={`meter${estimateUnavailable ? " is-unavailable" : ""}`} role="img" aria-label={storageAria}>
            {estimateUnavailable ? null : (
              <span style={{ width: `${usage > 0 ? Math.max(1, usagePercent) : 0}%` }} />
            )}
          </div>

          <details className="opt-details opt-storage">
            <summary>
              <span>{t("options.localArchive")}</span>
              <span className="opt-summary-meta">{t("options.posts", { count: formatCount(posts) })}</span>
              <ChevronDownIcon className="opt-chevron" aria-hidden="true" />
            </summary>
            <div className="opt-details-body">
              <p className="opt-note">{t("options.storageDesc")}</p>
              <div className="storage-box">
                <div className="storage-box-head">
                  <span>{t("options.localArchive")}</span>
                  <strong>{t("options.posts", { count: formatCount(posts) })}</strong>
                </div>
                <div className="storage-box-foot">
                  <span>{usageLabel}</span>
                  <span>{t("options.device")}</span>
                </div>
                <div className="storage-actions">
                  {persisted === false ? (
                    <button type="button" className="btn btn-sm" onClick={() => void askPersist()}>
                      {t("options.persistStorage")}
                    </button>
                  ) : null}
                  {persisted === true ? <span className="ok-note">{t("options.storagePersisted")}</span> : null}
                  <button type="button" className="btn btn-sm" onClick={() => void runRepair()} disabled={busy}>
                    {t("options.repair")}
                  </button>
                </div>
                <p className="muted small storage-hint">{t("options.repairHint")}</p>
              </div>
            </div>
          </details>
        </section>

        <section className="panel opt-section opt-backup" aria-labelledby="opt-backup-title">
          <div className="opt-section-head">
            <h2 id="opt-backup-title">
              <span className="opt-h-icon" aria-hidden="true">
                <DownloadIcon />
              </span>
              {t("options.backupSection")}
            </h2>
            <p>{t("options.backupLead")}</p>
          </div>

          <div className="opt-backup-actions">
            <button
              type="button"
              className="btn btn-primary opt-export-primary"
              onClick={() => void exportAll("zip")}
              disabled={busy}
            >
              <DownloadIcon aria-hidden="true" /> {t("options.exportZip")}
            </button>
            <details
              className="opt-more"
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !event.currentTarget.open) return;
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }}
            >
              <summary className="ui-dropdown-trigger opt-more-summary">
                {t("options.moreFormats")}
                <ChevronDownIcon className="ui-dropdown-chevron" aria-hidden="true" />
              </summary>
              <div className="opt-more-list ui-dropdown-menu">
                <button
                  type="button"
                  className="opt-more-item ui-dropdown-item"
                  disabled={busy}
                  onClick={(event) => {
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    void exportAll("json");
                  }}
                >
                  {t("options.exportJson")}
                </button>
                <button
                  type="button"
                  className="opt-more-item ui-dropdown-item"
                  disabled={busy}
                  onClick={(event) => {
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    void exportAll("markdown");
                  }}
                >
                  {t("options.exportMarkdown")}
                </button>
              </div>
            </details>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
            >
              <UploadIcon aria-hidden="true" /> {t("options.import")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.skbk,.zip,.md,.markdown,application/json,application/zip,text/markdown"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleFile(file);
                event.target.value = "";
              }}
            />
          </div>

          <p className="opt-note opt-data-note">{t("options.dataDesc")}</p>

          {trimmed ? (
            <p className="muted small import-trim-note" role="status">
              {t("options.toastTrimmed", { fields: trimFieldsLabel(trimmed) })}
            </p>
          ) : null}

          {pending ? (
            <div className="unlock-box" role="group" aria-label={t("options.unlockTitle")}>
              <div className="unlock-head">
                <LockIcon aria-hidden="true" />
                <span>{t("options.unlockHint", { name: pending.name })}</span>
              </div>
              <div className="unlock-row">
                <input
                  className="input"
                  type="password"
                  autoFocus
                  autoComplete="off"
                  value={passphrase}
                  placeholder={t("options.passphrasePlaceholder")}
                  aria-label={t("options.passphrase")}
                  onChange={(event) => setPassphrase(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void unlockBackup();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void unlockBackup()}
                  disabled={busy || passphrase.length === 0}
                >
                  {t("options.unlock")}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    setPending(null);
                    setPassphrase("");
                  }}
                >
                  {t("options.cancel")}
                </button>
              </div>
            </div>
          ) : (
            <details className="opt-details opt-encrypted">
              <summary>
                <LockIcon className="opt-summary-icon" aria-hidden="true" />
                <span>{t("options.backupHead")}</span>
                <ChevronDownIcon className="opt-chevron" aria-hidden="true" />
              </summary>
              <div className="opt-details-body">
                <div className="backup-box">
                  <div className="backup-head">
                    <span className="setting-label">{t("options.backupHead")}</span>
                    <span className="setting-hint">{t("options.backupDesc")}</span>
                  </div>
                  <div className="unlock-row">
                    <input
                      className="input"
                      type="password"
                      autoComplete="new-password"
                      value={passphrase}
                      placeholder={t("options.passphrasePlaceholder")}
                      aria-label={t("options.passphrase")}
                      onChange={(event) => setPassphrase(event.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void downloadEncrypted()}
                      disabled={busy || passphrase.length === 0}
                    >
                      <DownloadIcon aria-hidden="true" /> {t("options.downloadBackup")}
                    </button>
                  </div>
                  <div
                    className={`pass-meter${passphrase.length === 0 ? " is-empty" : ""}`}
                    aria-label={t("options.passphraseMeter", { score: passphraseStrength(passphrase) })}
                    role="img"
                  >
                    {[0, 1, 2, 3].map((step) => (
                      <span key={step} className={step < passphraseStrength(passphrase) ? "is-on" : ""} />
                    ))}
                  </div>
                  <p className="muted small backup-hint">{t("options.passphraseHint")}</p>
                </div>
              </div>
            </details>
          )}
        </section>

        <section className="panel opt-section opt-danger" aria-labelledby="opt-danger-title">
          <div className="opt-section-head">
            <h2 id="opt-danger-title">
              <span className="opt-h-icon" aria-hidden="true">
                <TrashIcon />
              </span>
              {t("options.dangerHead")}
            </h2>
            <p>{t("options.clearHint")}</p>
          </div>
          <button
            ref={clearTriggerRef}
            type="button"
            className="btn btn-danger"
            onClick={() => setConfirmClear(true)}
          >
            <TrashIcon aria-hidden="true" /> {t("options.clear")}
          </button>
        </section>

        <footer className="opt-footer">
          <details className="opt-details opt-how">
            <summary>
              <span>{t("options.howHead")}</span>
              <ChevronDownIcon className="opt-chevron" aria-hidden="true" />
            </summary>
            <div className="opt-details-body">
              <p className="opt-note">{t("options.intro")}</p>
              <ul className="about-list">
                <li>
                  <LockIcon aria-hidden="true" />
                  <span>
                    <strong>{t("options.aboutLocalBold")}</strong> {t("options.aboutLocalBody")}
                  </span>
                </li>
                <li>
                  <CheckIcon aria-hidden="true" />
                  <span>
                    <strong>{t("options.aboutSeenBold")}</strong> {t("options.aboutSeenBody")}
                  </span>
                </li>
                <li>
                  <InfoIcon aria-hidden="true" />
                  <span>
                    <strong>{t("options.aboutFragileBold")}</strong> {t("options.aboutFragileBody")}
                  </span>
                </li>
              </ul>
              <p className="opt-note">{t("options.languageHint")}</p>
            </div>
          </details>
          <p className="about-version" onClick={unlockSurfaces}>
            {t("options.version", { version: browser.runtime.getManifest().version })}
          </p>
        </footer>
      </main>

      {confirmClear ? (
        <div
          className="opt-dialog-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setConfirmClear(false);
          }}
        >
          <div
            ref={dialogRef}
            className="opt-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="opt-confirm-title"
            aria-describedby="opt-confirm-text opt-confirm-hint"
          >
            <span className="opt-dialog-mark" aria-hidden="true">
              <TrashIcon />
            </span>
            <h2 id="opt-confirm-title">{t("options.clearTitle")}</h2>
            <p id="opt-confirm-text">{t("options.confirmText", { count: formatCount(posts) })}</p>
            <p id="opt-confirm-hint" className="opt-dialog-sub">
              {t("options.clearHint")}
            </p>
            <div className="opt-dialog-actions">
              <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={() => setConfirmClear(false)}>
                {t("options.cancel")}
              </button>
              <button type="button" className="btn btn-danger-solid" onClick={() => void clearEverything()}>
                {t("options.confirmYes")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
