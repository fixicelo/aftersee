import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocale, type MessageKey } from "@/lib/i18n";
import { CloseIcon, HelpIcon, SearchIcon } from "@/lib/ui/icons";

const RECENT_KEY = "aftersee:recent-searches";

/** Chrome on macOS shows ⌘; Windows and Linux show Ctrl. */
function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = navigator.platform ?? "";
  const userAgent = navigator.userAgent ?? "";
  return /mac/i.test(platform) || /macintosh|mac os x/i.test(userAgent);
}

const EXAMPLES: Array<{ query: string; hintKey: MessageKey }> = [
  { query: "from:mira", hintKey: "library.search.hint.from" },
  { query: "japan OR korea", hintKey: "library.search.hint.or" },
  { query: "has:image", hintKey: "library.search.hint.hasImage" },
  { query: "before:2026-12-08", hintKey: "library.search.hint.before" },
  { query: "has:quote", hintKey: "library.search.hint.hasQuote" },
  { query: "quoted:museum", hintKey: "library.search.hint.quoted" },
  { query: "is:ad", hintKey: "library.search.hint.isAd" },
  { query: "in:group", hintKey: "library.search.hint.inGroup" },
  { query: "tag:japan", hintKey: "library.search.hint.tag" },
  { query: "platform:x", hintKey: "library.search.hint.platform" },
  { query: "after:2026-12-01", hintKey: "library.search.hint.after" },
];

function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}

function writeRecent(list: string[]): void {
  try {
    if (list.length === 0) {
      localStorage.removeItem(RECENT_KEY);
    } else {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    }
  } catch {
    // Recent searches are a convenience; storage may be unavailable.
  }
}

export default function SearchBar({
  value,
  onChange,
  onSubmit,
  inputRef,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useLocale();
  const [helpOpen, setHelpOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [shortcut] = useState(() => (isMacPlatform() ? "⌘K" : "Ctrl K"));
  const wrapRef = useRef<HTMLDivElement>(null);
  const recentRef = useRef<HTMLDivElement>(null);
  const focusAfterRemoveRef = useRef<number | null>(null);

  useEffect(() => setRecent(readRecent()), []);

  useEffect(() => {
    const removedIndex = focusAfterRemoveRef.current;
    if (!helpOpen || removedIndex === null) return;
    focusAfterRemoveRef.current = null;
    const removeButtons = recentRef.current?.querySelectorAll<HTMLButtonElement>(".search-recent-remove");
    const nextButton = removeButtons?.[Math.min(removedIndex, removeButtons.length - 1)];
    (nextButton ?? inputRef.current)?.focus();
  }, [recent, helpOpen, inputRef]);

  useEffect(() => {
    if (!helpOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setHelpOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHelpOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [helpOpen]);

  const commit = (next: string) => {
    const clean = next.trim();
    if (!clean) return;
    const list = [clean, ...readRecent().filter((item) => item !== clean)].slice(0, 5);
    writeRecent(list);
    setRecent(list);
  };

  const removeRecent = (item: string, index: number) => {
    const list = readRecent().filter((existing) => existing !== item);
    focusAfterRemoveRef.current = index;
    writeRecent(list);
    setRecent(list);
  };

  const clearRecent = () => {
    writeRecent([]);
    setRecent([]);
    inputRef.current?.focus();
  };

  return (
    <div className="search" ref={wrapRef}>
      <SearchIcon />
      <input
        ref={inputRef}
        className="input search-input"
        type="search"
        placeholder={t("library.search.placeholder")}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          if (event.target.value) setHelpOpen(false);
        }}
        onFocus={() => {
          if (!value) setHelpOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit(value);
            setHelpOpen(false);
            onSubmit(value);
          }
        }}
        aria-label={t("library.search.aria")}
        autoComplete="off"
      />
      {value ? (
        <button
          className="icon-btn search-clear"
          onClick={() => {
            onChange("");
            onSubmit("");
            inputRef.current?.focus();
          }}
          aria-label={t("library.search.clear")}
        >
          ×
        </button>
      ) : (
        <span className="search-kbd" aria-hidden="true">
          {shortcut}
        </span>
      )}
      <button
        className={`icon-btn search-help-btn${helpOpen ? " is-active" : ""}`}
        onClick={() => setHelpOpen((open) => !open)}
        aria-label={t("library.search.tipsAria")}
        aria-expanded={helpOpen}
      >
        <HelpIcon />
      </button>

      {helpOpen ? (
        <div className="search-help" role="dialog" aria-label={t("library.search.tipsAria")}>
          <div className="search-help-head">
            <strong>{t("library.search.helpTitle")}</strong>
            <span>{t("library.search.helpSub")}</span>
          </div>
          <div className="search-examples">
            {EXAMPLES.map((example) => (
              <button
                key={example.query}
                className="search-example"
                onClick={() => {
                  onChange(example.query);
                  onSubmit(example.query);
                  setHelpOpen(false);
                  inputRef.current?.focus();
                }}
              >
                <code>{example.query}</code>
                <span>{t(example.hintKey)}</span>
              </button>
            ))}
          </div>
          <p className="search-help-note">
            {t("library.search.noteLead")}
            <code>-word</code>
            {t("library.search.noteTail")}
            {t("library.search.noteOr")}
          </p>
          {recent.length > 0 ? (
            <div className="search-recent" ref={recentRef}>
              <div className="search-recent-head">
                <span className="side-section-title">{t("library.search.recent")}</span>
                <button
                  type="button"
                  className="link-btn search-recent-clear"
                  onClick={clearRecent}
                  aria-label={t("library.search.clearRecentAria")}
                >
                  {t("library.search.clearRecent")}
                </button>
              </div>
              <ul className="search-recent-list">
                {recent.map((item, index) => (
                  <li key={item} className="search-recent-item">
                    <button
                      type="button"
                      className="search-recent-query"
                      title={item}
                      onClick={() => {
                        onChange(item);
                        onSubmit(item);
                        setHelpOpen(false);
                      }}
                    >
                      {item}
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm search-recent-remove"
                      onClick={() => removeRecent(item, index)}
                      aria-label={t("library.search.removeRecent", { query: item })}
                      title={t("library.search.removeRecent", { query: item })}
                    >
                      <CloseIcon />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
