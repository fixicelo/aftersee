import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CapturedPost, Collection } from "@/lib/types";
import { updatePost } from "@/lib/db";
import { formatDateTime } from "@/lib/time";
import { useLocale } from "@/lib/i18n";
import { ChevronDownIcon } from "@/lib/ui/icons";
import { CollectionCombobox } from "./Collections";
import { effectivePostedAt, fromDateTimeLocal, toDateTimeLocal } from "./helpers";

type PostExtrasBarProps = {
  post: CapturedPost;
  collections: Collection[];
  tagEditorOpen: boolean;
  onTagEditorOpen: () => void;
  onTagEditorClose: () => void;
  onToggleCollection: (collection: Collection, member: boolean) => void;
  onCreateCollection: (name: string) => Promise<boolean>;
  canReorder?: boolean;
  onMoveInCollection?: (direction: -1 | 1) => void;
  onChanged: () => void;
  onToast: (message: string) => void;
};

type ExtrasSlots = {
  toolbar: HTMLElement | null;
  posted: HTMLElement | null;
  collections: HTMLElement | null;
};

/**
 * The drawer renders the slots. `PostExtrasBar` is mounted as a sibling by
 * Library.tsx (that call cannot change), so it portals its collection, reorder
 * and date-edit controls into the slots when a drawer is on screen. Without a
 * drawer (isolated renders, tests) it falls back to a small standalone strip.
 */
function readSlots(): ExtrasSlots | null {
  if (typeof document === "undefined") return null;
  const find = (name: string) =>
    document.querySelector<HTMLElement>(`.dw-drawer [data-de-slot="${name}"]`);
  const toolbar = find("toolbar");
  const posted = find("posted");
  const collections = find("collections");
  if (!toolbar && !posted && !collections) return null;
  return { toolbar, posted, collections };
}

// Let the drawer ask the library (through the mounted bar) to reload after an
// ad-flag change: Library only passes `onChanged` to PostExtrasBar.
let changeSink: (() => void) | null = null;

/** Called by the drawer after it writes a field itself. */
export function notifyPostChanged(): void {
  changeSink?.();
}

/**
 * Old action strip + its controls. The controls now live inside the drawer
 * (header tools, the 發佈 meta cell, the 合集 meta cell); this component only
 * keeps the state and portals the pieces where they belong.
 */
export function PostExtrasBar({
  post,
  collections,
  tagEditorOpen,
  onTagEditorClose,
  onToggleCollection,
  onCreateCollection,
  canReorder = false,
  onMoveInCollection,
  onChanged,
  onToast,
}: PostExtrasBarProps) {
  const { t } = useLocale();
  const [slots, setSlots] = useState<ExtrasSlots | null>(null);
  const [dateDraft, setDateDraft] = useState(() => toDateTimeLocal(effectivePostedAt(post)));
  const [savingDate, setSavingDate] = useState(false);
  const [dateSaved, setDateSaved] = useState(false);
  const [dateEditing, setDateEditing] = useState(false);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const changeRef = useRef(onChanged);

  useEffect(() => {
    changeRef.current = onChanged;
  }, [onChanged]);

  useEffect(() => {
    const handler = () => changeRef.current();
    changeSink = handler;
    return () => {
      if (changeSink === handler) changeSink = null;
    };
  }, []);

  // Slots are rendered by the sibling PostDrawer in the same commit, so read
  // them after DOM mutation and before paint (no visible leftover strip).
  useLayoutEffect(() => {
    setSlots(readSlots());
    // The drawer no longer sits under a fixed strip; drop the old offset.
    document.documentElement.style.removeProperty("--sk-extras-h");
  }, [post.id]);

  useEffect(() => {
    setDateDraft(toDateTimeLocal(effectivePostedAt(post)));
    setDateSaved(false);
    setDateEditing(false);
  }, [post.id, post.postedAt, post.postedLabel, post.capturedAt]);

  useEffect(() => {
    if (!dateEditing) return;
    dateInputRef.current?.focus();
  }, [dateEditing]);

  // "t" opens the tag editor in the library. There is now only one editor —
  // the always-visible chip editor in the drawer — so the shortcut just puts
  // the caret in its add-tag field.
  useEffect(() => {
    if (!tagEditorOpen) return;
    const timer = window.setTimeout(() => {
      // Collections use the same input classes; only the tag editor lives in
      // the tags group.
      document.querySelector<HTMLInputElement>(".dw-drawer .dw-tags .dw-tag-input")?.focus();
      onTagEditorClose();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [tagEditorOpen, onTagEditorClose]);

  // Prefer the real posted time, then a date derived from the platform's
  // label ("编辑于 昨天 <time>", "<N> 小时前", "<M月D日>"). Capture time is only
  // the last resort, so the picker never contradicts the drawer and the date
  // only becomes dirty once the user actually changes it.
  const originalDraft = toDateTimeLocal(effectivePostedAt(post));
  const parsed = fromDateTimeLocal(dateDraft);
  // Compare at the picker's minute precision: a posted timestamp with seconds
  // (or a relative label like "3 hours ago") must not look edited on open.
  const dateDirty = parsed !== null && dateDraft !== originalDraft;
  // The displayed "Posted" value must never claim capture time as the post
  // date: when the platform exposed neither a timestamp nor a label it reads
  // "—" (the date picker still uses effectivePostedAt as its convenience
  // starting point, but only the displayed value distinguishes unknown dates).
  const shownDate = post.postedAt != null
    ? formatDateTime(post.postedAt)
    : post.postedLabel || "—";
  async function saveDate() {
    if (parsed === null) {
      onToast(t("library.extras.invalidDate"));
      return;
    }
    setSavingDate(true);
    try {
      await updatePost(post.id, { postedAt: parsed });
      setDateSaved(true);
      setDateEditing(false);
      onToast(t("library.extras.dateEdited"));
      onChanged();
    } catch {
      onToast(t("library.extras.dateFailed"));
    } finally {
      setSavingDate(false);
    }
  }

  const dateControl = (
    <span
      className={`dw-date${dateEditing ? " is-editing" : ""}`}
      title={t("library.extras.capturedTitle", { date: formatDateTime(post.capturedAt) })}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (!event.currentTarget.contains(next)) setDateEditing(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && dateEditing) {
          event.preventDefault();
          event.stopPropagation();
          setDateEditing(false);
        }
      }}
    >
      <button
        type="button"
        className="dw-date-display"
        aria-label={`${t("library.extras.postedDateAria")}: ${shownDate}`}
        onClick={() => setDateEditing(true)}
        onFocus={() => setDateEditing(true)}
      >
        {shownDate}
      </button>
      <input
        ref={dateInputRef}
        type="datetime-local"
        className="input post-date-input dw-date-input"
        aria-label={t("library.extras.postedDateAria")}
        value={dateDraft}
        onChange={(event) => {
          setDateDraft(event.target.value);
          setDateSaved(false);
          setDateEditing(true);
        }}
        onFocus={() => setDateEditing(true)}
      />
      {dateDirty ? (
        <button type="button" className="btn btn-sm dw-date-save" disabled={savingDate} onClick={saveDate}>
          {savingDate ? t("library.common.saving") : t("library.extras.saveDate")}
        </button>
      ) : null}
      {dateSaved && !dateDirty ? (
        <span className="post-extras-hint dw-date-hint">{t("library.extras.dateEditedHint")}</span>
      ) : null}
    </span>
  );

  const collectionsControl = (
    <CollectionCombobox
      collections={collections}
      postId={post.id}
      onCreate={onCreateCollection}
      onToggle={onToggleCollection}
    />
  );

  const toolbar = (
    <>
      {canReorder && onMoveInCollection ? (
        <>
          <button
            type="button"
            className="icon-btn dw-toolicon"
            onClick={() => onMoveInCollection(-1)}
            title={t("library.extras.moveUpTitle")}
            aria-label={t("library.extras.moveUpTitle")}
          >
            <ChevronDownIcon className="dw-flip" />
          </button>
          <button
            type="button"
            className="icon-btn dw-toolicon"
            onClick={() => onMoveInCollection(1)}
            title={t("library.extras.moveDownTitle")}
            aria-label={t("library.extras.moveDownTitle")}
          >
            <ChevronDownIcon />
          </button>
        </>
      ) : null}
    </>
  );

  if (!slots) {
    // No drawer on screen (isolated render). Keep the controls reachable.
    return (
      <div className="post-extras" role="region" aria-label={t("library.extras.actionsAria")}>
        <div className="post-extras-inner">
          {dateControl}
          {collectionsControl}
        </div>
      </div>
    );
  }

  return (
    <>
      {slots.toolbar ? createPortal(toolbar, slots.toolbar) : null}
      {slots.posted ? createPortal(dateControl, slots.posted) : null}
      {slots.collections ? createPortal(collectionsControl, slots.collections) : null}
    </>
  );
}
