import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { SortKey } from "@/lib/search";
import { useLocale } from "@/lib/i18n";
import { ChevronDownIcon } from "@/lib/ui/icons";

const SORT_OPTIONS = [
  { value: "relevance", labelKey: "library.sort.bestMatch" },
  { value: "seen", labelKey: "library.sort.recentlySeen" },
  { value: "recent", labelKey: "library.sort.newestFirst" },
  { value: "oldest", labelKey: "library.sort.oldestFirst" },
  { value: "author", labelKey: "library.sort.author" },
] as const;

/** Sort picker with the same pill trigger and menu surface as the layout picker. */
export function SortMenu({
  sort,
  onSort,
  queryActive,
}: {
  sort: SortKey;
  onSort: (value: SortKey) => void;
  queryActive: boolean;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusOnOpen = useRef<number | null>(null);
  const menuId = useId();
  const options = SORT_OPTIONS.filter((option) => option.value !== "relevance" || queryActive);
  const current = options.find((option) => option.value === sort) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open || focusOnOpen.current === null) return;
    optionRefs.current[focusOnOpen.current]?.focus();
    focusOnOpen.current = null;
  }, [open]);

  const closeMenu = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const selectSort = (next: SortKey) => {
    closeMenu(true);
    onSort(next);
  };

  const openMenu = (focusIndex: number) => {
    focusOnOpen.current = focusIndex;
    setOpen(true);
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (open) return;
    const activeIndex = Math.max(options.findIndex((option) => option.value === current.value), 0);
    openMenu(event.key === "ArrowDown" ? 0 : activeIndex);
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const focusedIndex = optionRefs.current.findIndex((item) => item === document.activeElement);
    const focusOption = (index: number) => {
      const count = options.length;
      optionRefs.current[((index % count) + count) % count]?.focus();
    };

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusOption(focusedIndex + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusOption(focusedIndex < 0 ? -1 : focusedIndex - 1);
        break;
      case "Home":
        event.preventDefault();
        focusOption(0);
        break;
      case "End":
        event.preventDefault();
        focusOption(options.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        break;
      case "Tab":
        setOpen(false);
        break;
      default:
        break;
    }
  };

  if (!current) return null;

  return (
    <div className="sort-picker ui-dropdown" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`ui-dropdown-trigger sort-trigger${open ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={t("library.sort.aria")}
        onClick={() => {
          if (open) closeMenu(false);
          else openMenu(Math.max(options.findIndex((option) => option.value === sort), 0));
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="sort-label">{t(current.labelKey)}</span>
        <ChevronDownIcon className="ui-dropdown-chevron" />
      </button>

      {open ? (
        <div
          className="ui-dropdown-menu"
          id={menuId}
          role="menu"
          aria-label={t("library.sort.aria")}
          onKeyDown={handleMenuKeyDown}
        >
          {options.map((option, index) => {
            const active = option.value === current.value;
            return (
              <button
                key={option.value}
                ref={(element) => {
                  optionRefs.current[index] = element;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                tabIndex={-1}
                className={`ui-dropdown-item${active ? " is-active" : ""}`}
                onClick={() => selectSort(option.value)}
              >
                <span className="ui-dropdown-label">{t(option.labelKey)}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
