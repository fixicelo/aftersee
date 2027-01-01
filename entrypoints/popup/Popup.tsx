import { useCallback, useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { countPosts, dailyCounts, getAllPosts } from "@/lib/db";
import type { CaptureSelfTest } from "@/lib/capture/health";
import type { PageCaptureResponse } from "@/lib/messaging";
import { getSettings, updateSettings, type Settings } from "@/lib/settings";
import { libraryHashFor, type LibraryLinkParams } from "@/lib/library-route";
import type { CapturedPost, DayCount, Platform } from "@/lib/types";
import { formatCount } from "@/lib/time";
import { useAgo } from "@/lib/ui/hooks";
import { useLocale, type MessageKey, type TranslateVars } from "@/lib/i18n";
import { PLATFORM_LIST, platformForUrl, platformLabel } from "@/lib/platforms";
import { highlightSegments, parseQuery, searchPosts, snippetAround, type MatchedPost } from "@/lib/search";
import { PlatformChip } from "@/lib/ui/PlatformChip";
import { BookmarkIcon, CloseIcon, SearchIcon, SettingsIcon } from "@/lib/ui/icons";
import BrandMark from "@/lib/ui/BrandMark";

/** How many inline search hits fit before "see all" takes over. */
const SEARCH_PREVIEW_COUNT = 4;

function openLibrary(params: LibraryLinkParams = {}) {
  const url = browser.runtime.getURL("/library.html") + libraryHashFor(params);
  void browser.tabs.create({ url });
  window.close();
}

function openWelcome() {
  void browser.tabs.create({ url: browser.runtime.getURL("/welcome.html") });
  window.close();
}

/** Text for a post that has no caption, so cards never render empty. */
function captionOrFallback(
  post: CapturedPost,
  t: (key: MessageKey, vars?: TranslateVars) => string,
): string {
  const text = post.text?.trim();
  if (text) return text;
  return t(post.hasMedia || post.media.length > 0 ? "popup.imageOnly" : "popup.noCaption");
}

export interface SelfTestTabLike {
  id?: number;
  url?: string;
  active?: boolean;
  windowId?: number;
}

/** Feeds Aftersee's content scripts are declared for (mirrors background.ts). */
const SELF_TEST_FEED =
  /^https:\/\/([a-z0-9-]+\.)*(facebook\.com|instagram\.com|threads\.com|threads\.net|x\.com|twitter\.com|xiaohongshu\.com|rednote\.com|reddit\.com|news\.ycombinator\.com|substack\.com|bsky\.app|youtube\.com|youtu\.be|weibo\.com|weibo\.cn|zhihu\.com|douyin\.com)\//i;

/**
 * Tabs worth asking for a capture self-test when the popup runs in a tab of
 * its own (the active tab is then the popup, not a feed). Real feed tabs are
 * preferred when their URL is visible, then tabs in the popup's own window,
 * then the active tab; Aftersee's own pages and browser pages are skipped.
 */
export function selfTestCandidates<T extends SelfTestTabLike>(
  tabs: readonly T[],
  self: { id?: number; windowId?: number },
): T[] {
  const usable = tabs.filter((tab) => {
    if (tab.id === undefined || tab.id === self.id) return false;
    if (tab.url && /^(chrome|edge|about|chrome-extension|moz-extension|devtools|view-source):/i.test(tab.url)) {
      return false;
    }
    return true;
  });
  const score = (tab: T) => {
    let value = 0;
    if (self.windowId !== undefined && tab.windowId === self.windowId) value += 4;
    if (tab.active) value += 2;
    if (tab.url && SELF_TEST_FEED.test(tab.url)) value += 8;
    return value;
  };
  return [...usable].sort((a, b) => score(b) - score(a));
}

/**
 * How informative a self-test answer is when several tabs were tried: a real
 * engine answer beats an attachment/permission complaint, which beats "not a
 * watched feed". Higher wins; ties keep the earlier candidate.
 */
export function selfTestResultRank(result: CaptureSelfTest): number {
  if (result.ok) return 100;
  if (result.code === "no-items" || result.code === "no-draft" || result.code === "error") return 60;
  if (result.code === "not-injected") return result.itemsInDom > 0 ? 40 : 20;
  if (result.code === "unrecognised") return 10;
  return 0;
}

/** Pick the most useful answer from the candidate tabs, or null when none replied. */
export function pickSelfTestResult(
  results: ReadonlyArray<CaptureSelfTest | null | undefined>,
): CaptureSelfTest | null {
  let best: CaptureSelfTest | null = null;
  let bestRank = -1;
  for (const result of results) {
    if (!result) continue;
    const rank = selfTestResultRank(result);
    if (rank > bestRank) {
      best = result;
      bestRank = rank;
    }
  }
  return best;
}

const SELF_TEST_FIELD_KEYS: Record<"author" | "text" | "link", MessageKey> = {
  author: "capture.selftest.field.author",
  text: "capture.selftest.field.text",
  link: "capture.selftest.field.link",
};

/** Localized diagnosis for a self-test answer, falling back to its English reason. */
function selfTestReason(t: (key: MessageKey, vars?: TranslateVars) => string, result: CaptureSelfTest): string {
  if (!result.reasonKey) return result.reason;
  const vars: TranslateVars = { ...(result.reasonVars ?? {}) };
  if (result.missingFields?.length) {
    vars.fields = result.missingFields
      .map((field) => t(SELF_TEST_FIELD_KEYS[field]))
      .join(t("capture.selftest.listAnd"));
  }
  return t(result.reasonKey, vars);
}

export default function Popup() {
  const { t } = useLocale();
  const ago = useAgo();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [week, setWeek] = useState<DayCount[]>([]);
  const [totalKept, setTotalKept] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<MatchedPost[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchTick, setSearchTick] = useState(0);
  const [tabPlatform, setTabPlatform] = useState<Platform | null>(null);
  const [pageState, setPageState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [pageMessage, setPageMessage] = useState("");
  const allPostsRef = useRef<CapturedPost[] | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const [nextSettings, weekCounts, total] = await Promise.all([
      getSettings(),
      dailyCounts(7),
      countPosts(),
    ]);
    setSettings(nextSettings);
    setWeek(weekCounts);
    setTotalKept(total);
    // A saved page (or anything else that changed the archive) invalidates the
    // lazily-loaded search corpus.
    allPostsRef.current = null;
    setSearchTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Which feed is this tab? activeTab lets the toolbar popup see the URL; when
  // the popup runs as its own tab the URL is the extension, i.e. "web".
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        const platform = tab?.url ? platformForUrl(tab.url) : "web";
        if (!cancelled && platform !== "web") setTabPlatform(platform);
      } catch {
        /* the popup still works without the active tab */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const trimmedQuery = query.trim();
  const parsedSearch = trimmedQuery ? parseQuery(trimmedQuery) : null;

  // Search runs against the archive in this browser only. The full post list
  // is loaded on the first keystroke and kept until the archive changes.
  useEffect(() => {
    if (!trimmedQuery) {
      setMatches(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          let posts = allPostsRef.current;
          if (!posts) {
            posts = await getAllPosts();
            allPostsRef.current = posts;
          }
          const next = searchPosts(posts, { text: trimmedQuery, sort: "relevance" });
          if (!cancelled) setMatches(next);
        } catch {
          if (!cancelled) setMatches([]);
        } finally {
          if (!cancelled) setSearching(false);
        }
      })();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedQuery, searchTick]);

  const toggleEnabled = async () => {
    if (!settings) return;
    const next = await updateSettings({ enabled: !settings.enabled });
    setSettings(next);
  };

  const saveThisPage = async () => {
    setPageState("saving");
    setPageMessage("");
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        setPageState("error");
        setPageMessage(t("popup.noActiveTab"));
        return;
      }
      const response = (await browser.runtime.sendMessage({
        type: "capture/page",
        tabId: tab.id,
      })) as PageCaptureResponse | null;
      if (!response?.ok) {
        setPageState("error");
        setPageMessage(response?.errorKey ? t(response.errorKey) : response?.error ?? t("popup.saveFailed"));
        return;
      }
      setPageState("saved");
      setPageMessage(
        response.updated ? t("popup.saveUpdated") : t("popup.saveKept"),
      );
      await load();
    } catch {
      setPageState("error");
      setPageMessage(t("popup.saveFailed"));
    }
  };

  const today = week[0]?.count ?? 0;
  const weekTotal = week.reduce((sum, day) => sum + day.count, 0);
  const paused = settings ? !settings.enabled : false;
  // Until the data notice is agreed to nothing is captured, so the popup must
  // not claim otherwise: say setup is unfinished and offer a way back.
  const needsSetup = settings ? !settings.onboardingDone : false;
  // "web" is the manual "Save this page" path, not a watched feed.
  const watchedFeeds = PLATFORM_LIST.filter((platform) => platform !== "web");
  const enabledFeeds = settings ? watchedFeeds.filter((platform) => settings.platforms[platform]) : [];
  const hasEnabledFeeds = enabledFeeds.length > 0;
  const tabFeedEnabled = tabPlatform ? Boolean(settings?.platforms[tabPlatform]) : false;

  return (
    <div className="popup">
      <div className="pop-status">
        <div className="pop-brand">
          <BrandMark className="pop-brand-icon" />
          <span className="wordmark">Aftersee</span>
        </div>
        {needsSetup ? null : (
          <button
            type="button"
            className="pop-switch"
            onClick={() => void toggleEnabled()}
            disabled={!settings}
            role="switch"
            aria-checked={settings ? !paused : false}
            aria-label={t("popup.keepWhileScrollAria")}
            title={paused ? t("popup.resumeCapture") : t("popup.pauseCapture")}
          >
            <span className="pop-switch-track" aria-hidden="true">
              <span className="pop-switch-knob" />
            </span>
          </button>
        )}
        <a
          className="icon-btn pop-gear"
          href={browser.runtime.getURL("/options.html")}
          target="_blank"
          rel="noreferrer"
          title={t("popup.settings")}
          aria-label={t("popup.settings")}
        >
          <SettingsIcon />
        </a>
      </div>

      {needsSetup ? (
        <div className="pop-setup">
          <p>{t("popup.setupNeededBody")}</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={openWelcome}>
            {t("popup.finishSetup")}
          </button>
        </div>
      ) : null}

      {paused && !needsSetup ? (
        <p className="paused-note">{t("popup.pausedBody")}</p>
      ) : null}

      {!needsSetup && !paused && !hasEnabledFeeds ? (
        <p className="pop-feed-off">
          {t("popup.healthEmpty")}{" "}
          <a className="link-btn health-change" href={browser.runtime.getURL("/options.html")} target="_blank" rel="noreferrer">
            {t("popup.change")}
          </a>
        </p>
      ) : null}

      {settings && !needsSetup ? (
        <>
          <p className="pop-stats">
            {t("popup.statsLine", {
              today: formatCount(today),
              week: formatCount(weekTotal),
              total: formatCount(totalKept ?? 0),
            })}
          </p>

          {tabPlatform ? (
            <p className={`pop-tabline${tabFeedEnabled ? "" : " is-off"}`}>
              {tabFeedEnabled
                ? t(enabledFeeds.length === 1 ? "popup.watchingOne" : "popup.watchingMany", { count: formatCount(enabledFeeds.length) })
                : t("popup.tabOff", { platform: platformLabel(tabPlatform) })}
            </p>
          ) : null}

          <form
            className="pop-search"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              if (trimmedQuery) openLibrary({ query: trimmedQuery });
            }}
          >
            <div className="pop-search-field">
              <SearchIcon className="pop-search-icon" />
              <label className="sr-only" htmlFor="popup-search">
                {t("popup.searchAria")}
              </label>
              <input
                ref={searchInputRef}
                id="popup-search"
                className="pop-search-input"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) {
                    event.preventDefault();
                    setQuery("");
                  }
                }}
                placeholder={t("popup.searchPlaceholder")}
                aria-describedby={trimmedQuery ? undefined : "popup-search-hint"}
                autoComplete="off"
                spellCheck={false}
                enterKeyHint="search"
                autoFocus
              />
              {query ? (
                <button
                  type="button"
                  className="icon-btn icon-btn-sm pop-search-clear"
                  aria-label={t("popup.clearSearch")}
                  onClick={() => {
                    setQuery("");
                    searchInputRef.current?.focus();
                  }}
                >
                  <CloseIcon />
                </button>
              ) : null}
              <button type="submit" className="sr-only">
                {t("popup.searchSubmit")}
              </button>
            </div>
            {!trimmedQuery ? (
              <p className="pop-search-hint" id="popup-search-hint">
                {t("popup.searchHint")}
              </p>
            ) : null}
          </form>

          {trimmedQuery ? (
            <section className="pop-results" aria-label={t("popup.searchResultsAria")}>
              <div className="pop-results-head">
                <span className="pop-results-count">
                  {searching
                    ? t("popup.searching")
                    : matches
                      ? t(matches.length === 1 ? "popup.searchCountOne" : "popup.searchCount", {
                          count: formatCount(matches.length),
                        })
                      : ""}
                </span>
                {!searching && matches && matches.length > 0 ? (
                  <button
                    type="button"
                    className="link-btn pop-results-all"
                    onClick={() => openLibrary({ query: trimmedQuery })}
                  >
                    {t("popup.searchAll", { count: formatCount(matches.length) })}
                  </button>
                ) : null}
              </div>
              {matches && matches.length > 0 ? (
                <ul className="pop-results-list">
                  {matches.slice(0, SEARCH_PREVIEW_COUNT).map(({ post }) => {
                    const base = captionOrFallback(post, t);
                    const snippet = parsedSearch ? snippetAround(base, parsedSearch, 140) : base;
                    const segments = parsedSearch ? highlightSegments(snippet, parsedSearch) : [{ text: snippet, match: false }];
                    return (
                      <li key={post.id}>
                        <button
                          type="button"
                          className="pop-result"
                          onClick={() => openLibrary({ postId: post.id })}
                        >
                          <PlatformChip platform={post.platform} context={post.context} withLabel={false} />
                          <span className="pop-result-text">
                            <span className="pop-result-author">{post.author.name}</span>
                            <span className="pop-result-snippet">
                              {segments.map((segment, index) =>
                                segment.match ? (
                                  <mark key={index}>{segment.text}</mark>
                                ) : (
                                  <span key={index}>{segment.text}</span>
                                ),
                              )}
                            </span>
                          </span>
                          <span className="pop-result-time">{ago(post.capturedAt)}</span>
                          {post.saved ? <BookmarkIcon className="pop-result-saved" aria-hidden="true" /> : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {matches && matches.length === 0 && !searching ? (
                <p className="pop-results-empty">{t("popup.searchEmpty")}</p>
              ) : null}
            </section>
          ) : totalKept === 0 ? (
            <p className="pop-empty">{t("popup.recentEmpty")}</p>
          ) : null}
        </>
      ) : null}

      <footer className="pop-foot">
        <div className="pop-actions">
          <button type="button" className="btn btn-primary pop-open" onClick={() => openLibrary()}>
            {t("popup.openLibrary")}
          </button>
          <button
            type="button"
            className="btn btn-ghost pop-save"
            onClick={() => void saveThisPage()}
            disabled={pageState === "saving"}
            title={t("popup.saveHint")}
            aria-describedby="pop-save-hint"
          >
            {pageState === "saving" ? t("popup.readingPage") : pageState === "saved" ? t("popup.saved") : t("popup.savePage")}
          </button>
          <span className="sr-only" id="pop-save-hint">
            {t("popup.saveHint")}
          </span>
        </div>
        {pageMessage ? (
          <p className={`page-save-note${pageState === "error" ? " is-error" : ""}`} role="status" aria-live="polite">
            {pageMessage}
          </p>
        ) : null}
      </footer>
    </div>
  );
}
