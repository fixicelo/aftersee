import { useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { libraryHashFor } from "@/lib/library-route";
import { DEFAULT_SETTINGS, getSettings, updateSettings } from "@/lib/settings";
import { AUTO_PLATFORMS, PLATFORMS, platformLabel, type AutoPlatform } from "@/lib/platforms";
import type { Platform } from "@/lib/types";
import {
  CheckIcon,
  ChevronDownIcon,
  CloudOffIcon,
  ExternalIcon,
  EyeIcon,
  LockIcon,
} from "@/lib/ui/icons";
import { LOCALES, LOCALE_LABELS, useLocale, type Locale, type MessageKey } from "@/lib/i18n";
import BrandMark from "@/lib/ui/BrandMark";

/** Home URLs for the 13 auto-captured feeds. Kept local so platforms.ts stays untouched. */
const HOME_URLS: Record<AutoPlatform, string> = {
  facebook: "https://www.facebook.com/",
  instagram: "https://www.instagram.com/",
  threads: "https://www.threads.net/",
  x: "https://x.com/",
  xiaohongshu: "https://www.xiaohongshu.com/",
  reddit: "https://www.reddit.com/",
  hackernews: "https://news.ycombinator.com/",
  substack: "https://substack.com/",
  bluesky: "https://bsky.app/",
  youtube: "https://www.youtube.com/",
  weibo: "https://weibo.com/",
  zhihu: "https://www.zhihu.com/",
  douyin: "https://www.douyin.com/",
};

const PRESETS: { labelKey: MessageKey; platforms: AutoPlatform[] }[] = [
  { labelKey: "welcome.presetAll", platforms: [...AUTO_PLATFORMS] },
  { labelKey: "welcome.presetNone", platforms: [] },
];

/** Says Option, not Alt, to the people whose keyboard actually labels it that way. */
function isAppleKeyboard() {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export default function Welcome() {
  const { locale, t, setLocale } = useLocale();
  const [platforms, setPlatforms] = useState<Record<Platform, boolean>>(DEFAULT_SETTINGS.platforms);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The platform chooser stays folded until someone asks to change the default set. */
  const [platformsOpen, setPlatformsOpen] = useState(false);
  /** Guards the late getSettings() result so it cannot overwrite a choice made while loading. */
  const chosen = useRef(false);
  const setupToggleRef = useRef<HTMLButtonElement>(null);
  const doneHeadingRef = useRef<HTMLHeadingElement>(null);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    void getSettings().then((next) => {
      if (!chosen.current) setPlatforms(next.platforms);
      if (next.onboardingDone) setDone(true);
    });
  }, []);

  useEffect(() => {
    document.title = t(done ? "meta.welcomeReadyTitle" : "meta.welcomeTitle");
  }, [done, t]);

  // A whole-page swap is a new step: move focus to the new heading and announce it.
  useEffect(() => {
    if (!settled) return;
    doneHeadingRef.current?.focus();
  }, [settled]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await updateSettings({ platforms, onboardingDone: true });
      setDone(true);
      setSettled(true);
    } catch (startError) {
      console.warn("Aftersee: could not save onboarding choices", startError);
      setError(t("welcome.saveError"));
    } finally {
      setBusy(false);
    }
  };

  const togglePlatform = (platform: AutoPlatform) => {
    chosen.current = true;
    setPlatforms((current) => ({ ...current, [platform]: !current[platform] }));
  };

  const applyPreset = (selected: AutoPlatform[]) => {
    chosen.current = true;
    setPlatforms((current) => {
      const next = { ...current };
      for (const platform of AUTO_PLATFORMS) next[platform] = selected.includes(platform);
      return next;
    });
  };

  const selectedCount = AUTO_PLATFORMS.filter((platform) => platforms[platform]).length;
  const anyPlatform = selectedCount > 0;
  const enabledPlatforms = AUTO_PLATFORMS.filter((platform) => platforms[platform]);
  const presetActive = (preset: AutoPlatform[]) =>
    AUTO_PLATFORMS.every((platform) => platforms[platform] === preset.includes(platform));

  const shortcutKeys = isAppleKeyboard() ? ["⌥", "⇧", "K"] : ["Alt", "Shift", "K"];

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <header className="welcome-brand">
          <BrandMark className="mark mark--large" />
          <div className="welcome-brand-text">
            <div className="welcome-word">Aftersee</div>
            <small>{t("welcome.brandTagline")}</small>
          </div>
          <div className="welcome-lang">
            <label className="welcome-lang-label" htmlFor="welcome-locale">
              {t("welcome.language")}
            </label>
            <select
              id="welcome-locale"
              className="input welcome-lang-select ui-select"
              value={locale}
              onChange={(event) => void setLocale(event.target.value as Locale)}
            >
              {LOCALES.map((option) => (
                <option key={option} value={option}>
                  {LOCALE_LABELS[option]}
                </option>
              ))}
            </select>
          </div>
        </header>

        {done ? (
          <main className="welcome-card welcome-done">
            <p className="sr-only" role="status">
              {t("welcome.readyAnnounce")}
            </p>
            <span className="welcome-done-mark" aria-hidden="true">
              <CheckIcon />
            </span>
            <h1 ref={doneHeadingRef} tabIndex={-1}>
              {anyPlatform ? t("welcome.doneTitle") : t("welcome.doneTitleNoFeeds")}
            </h1>

            {anyPlatform ? (
              <div className="done-feeds">
                <div className="done-feed-links">
                  {enabledPlatforms.map((platform) => (
                    <a
                      key={platform}
                      className="done-feed"
                      href={HOME_URLS[platform]}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {platformLabel(platform)} <ExternalIcon />
                    </a>
                  ))}
                </div>
              </div>
            ) : null}

            <p className="done-watch muted">
              {anyPlatform ? t("welcome.watching", { count: selectedCount }) : t("welcome.watchingNone")}
              {" · "}
              <a href={browser.runtime.getURL("/options.html")} target="_blank" rel="noreferrer">
                {t("welcome.changeInSettings")}
              </a>
              {" · "}
              <a
                href={browser.runtime.getURL("/library.html") + libraryHashFor()}
                target="_blank"
                rel="noreferrer"
              >
                {t("welcome.openLibrary")}
              </a>
            </p>
            <p className="welcome-foot muted">
              {t("welcome.tipPrefix")}{" "}
              {shortcutKeys.map((key, index) => (
                <span key={key}>
                  {index > 0 ? " + " : null}
                  <span className="kbd">{key}</span>
                </span>
              ))}{" "}
              {t("welcome.tipSuffix")}
            </p>
          </main>
        ) : (
          <main className="welcome-card">
            <div className="welcome-intro">
              <h1>
                <span>{t("welcome.heroTitleLead")}</span>
                <span className="welcome-hero-accent">{t("welcome.heroTitleEm")}</span>
              </h1>
              <p className="welcome-lede">{t("welcome.heroLede")}</p>
            </div>

            <div className="welcome-setup">
              <section
                className="setup-card"
                aria-labelledby="welcome-feeds-title"
                onKeyDown={(event) => {
                  if (event.key === "Escape" && platformsOpen) {
                    setPlatformsOpen(false);
                    setupToggleRef.current?.focus();
                  }
                }}
              >
                <div className="setup-head">
                  <h2 id="welcome-feeds-title">
                    {t("welcome.feedsTitle")}
                    <span className="setup-head-count">{t("welcome.watchCount", { count: selectedCount })}</span>
                  </h2>
                  <button
                    ref={setupToggleRef}
                    type="button"
                    className="btn btn-sm setup-toggle"
                    aria-expanded={platformsOpen}
                    aria-controls={platformsOpen ? "welcome-platforms" : undefined}
                    onClick={() => setPlatformsOpen((open) => !open)}
                  >
                    {platformsOpen ? t("welcome.closeFeeds") : t("welcome.changeFeeds")}
                    <ChevronDownIcon className={`setup-toggle-chevron${platformsOpen ? " is-open" : ""}`} />
                  </button>
                </div>

                {platformsOpen ? (
                  <div id="welcome-platforms" className="setup-panel">
                    <div className="setup-bar">
                      <div className="setup-presets" role="group" aria-label={t("welcome.presetsAria")}>
                        {PRESETS.map((preset) => {
                          const active = presetActive(preset.platforms);
                          return (
                            <button
                              key={preset.labelKey}
                              type="button"
                              className={`chip setup-preset${active ? " is-on" : ""}`}
                              onClick={() => applyPreset(preset.platforms)}
                              aria-pressed={active}
                            >
                              {t(preset.labelKey)}
                            </button>
                          );
                        })}
                      </div>
                      <p className="setup-count muted" aria-live="polite">
                        {t("welcome.selected", { count: selectedCount })}
                      </p>
                    </div>

                    <div className="setup-platforms">
                      {AUTO_PLATFORMS.map((platform) => {
                        const active = platforms[platform];
                        return (
                          <button
                            key={platform}
                            type="button"
                            className={`chip setup-platform${active ? " is-on" : ""}`}
                            onClick={() => togglePlatform(platform)}
                            aria-pressed={active}
                          >
                            <span
                              className="dot"
                              aria-hidden="true"
                              style={{ background: PLATFORMS[platform].tint }}
                            />
                            <span className="setup-platform-name">{platformLabel(platform)}</span>
                            <span className={`setup-check${active ? " is-on" : ""}`}>
                              {active ? <CheckIcon /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <p className="setup-hint muted">{t("welcome.setupHint")}</p>
                  </div>
                ) : anyPlatform ? (
                  <div className="setup-dots" aria-hidden="true">
                    {enabledPlatforms.map((platform) => (
                      <span
                        key={platform}
                        className="setup-dot"
                        style={{ background: PLATFORMS[platform].tint }}
                      />
                    ))}
                  </div>
                ) : null}
              </section>

              <section className="consent-card" aria-label={t("welcome.consentTitle")}>
                <ul className="consent-points">
                  <li>
                    <span className="consent-icon" aria-hidden="true">
                      <EyeIcon />
                    </span>
                    <span>{t("welcome.consentRead")}</span>
                  </li>
                  <li>
                    <span className="consent-icon" aria-hidden="true">
                      <LockIcon />
                    </span>
                    <span>{t("welcome.consentKeep")}</span>
                  </li>
                  <li>
                    <span className="consent-icon" aria-hidden="true">
                      <CloudOffIcon />
                    </span>
                    <span>{t("welcome.consentUse")}</span>
                  </li>
                </ul>
              </section>

              {error ? (
                <p className="setup-error" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="setup-actions">
                <button
                  className="btn btn-primary btn-lg setup-start"
                  onClick={() => void start()}
                  disabled={busy}
                >
                  {busy ? t("welcome.saving") : anyPlatform ? t("welcome.start") : t("welcome.startNoFeeds")}
                  <span className="setup-start-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
                {anyPlatform ? null : <p className="setup-note muted">{t("welcome.noFeedsNote")}</p>}
              </div>
            </div>
          </main>
        )}
      </div>
    </div>
  );
}
