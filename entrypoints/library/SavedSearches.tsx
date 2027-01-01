import { useState, type FormEvent } from "react";
import type { SavedSearch } from "@/lib/types";
import { MAX_SEARCH_NAME } from "@/lib/collections";
import { useLocale } from "@/lib/i18n";
import { TrashIcon } from "@/lib/ui/icons";
import { Modal } from "./Modal";
import { describeSavedSearch, kindLabel } from "./helpers";

type SidebarSavedSearchesProps = {
  searches: SavedSearch[];
  activeId: string | null;
  modified: boolean;
  canCreate: boolean;
  onApply: (search: SavedSearch) => void;
  onRename: (search: SavedSearch) => void;
  onDelete: (search: SavedSearch) => void;
  onCreate: () => void;
};

/** Sidebar section listing saved searches; active row shows a "modified" hint. */
export function SidebarSavedSearches({
  searches,
  activeId,
  modified,
  canCreate,
  onApply,
  onRename,
  onDelete,
  onCreate,
}: SidebarSavedSearchesProps) {
  const { t } = useLocale();
  return (
    <div className="side-section side-section--saved-searches">
      <div className="side-section-head">
        <h2 className="side-section-title">{t("library.savedSearches.title")}</h2>
        <button
          type="button"
          className="icon-btn side-add-btn"
          onClick={onCreate}
          disabled={!canCreate}
          title={canCreate ? t("library.savedSearches.saveTooltip") : t("library.savedSearches.saveDisabled")}
          aria-label={t("library.savedSearches.saveAria")}
        >
          +
        </button>
      </div>
      {searches.length === 0 ? (
        <p className="side-empty">{t("library.savedSearches.empty")}</p>
      ) : (
        <ul className="side-list">
          {searches.map((search) => {
            const active = search.id === activeId;
            return (
              <li key={search.id} className={`side-list-item${active ? " is-active" : ""}`}>
                <button
                  type="button"
                  className="side-list-btn"
                  onClick={() => onApply(search)}
                  aria-current={active ? "true" : undefined}
                  title={describeSavedSearch(search)}
                >
                  <span className="side-list-name">{search.name}</span>
                  {active && modified ? <span className="side-list-meta">{t("library.savedSearches.edited")}</span> : null}
                  <span className="side-list-count">
                    {search.filters.kind === "all" ? t("library.common.any") : kindLabel(search.filters.kind)}
                  </span>
                </button>
                <span className="side-list-actions">
                  <button
                    type="button"
                    className="icon-btn side-row-btn"
                    onClick={() => onRename(search)}
                    title={t("library.savedSearches.renameTitle")}
                    aria-label={t("library.savedSearches.renameAria", { name: search.name })}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="icon-btn side-row-btn is-danger"
                    onClick={() => onDelete(search)}
                    title={t("library.savedSearches.deleteTitle")}
                    aria-label={t("library.savedSearches.deleteAria", { name: search.name })}
                  >
                    <TrashIcon />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

type SavedSearchDialogProps = {
  mode: "create" | "rename";
  initialName?: string;
  summary: string;
  onClose: () => void;
  onSave: (name: string) => Promise<boolean>;
};

/** Names a saved search. The stored filters are supplied by the caller. */
export function SavedSearchDialog({ mode, initialName = "", summary, onClose, onSave }: SavedSearchDialogProps) {
  const { t } = useLocale();
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("library.savedSearches.nameRequired"));
      return;
    }
    if (trimmed.length > MAX_SEARCH_NAME) {
      setError(t("library.savedSearches.nameTooLong", { max: MAX_SEARCH_NAME }));
      return;
    }
    setSaving(true);
    try {
      const saved = await onSave(trimmed);
      if (saved) onClose();
      else setError(t("library.savedSearches.limitError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={mode === "create" ? t("library.savedSearches.dialogCreate") : t("library.savedSearches.renameTitle")}
      subtitle={summary}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            {t("library.common.cancel")}
          </button>
          <button type="submit" form="saved-search-form" className="btn btn-sm btn-primary" disabled={saving}>
            {saving ? t("library.common.saving") : mode === "create" ? t("library.savedSearches.save") : t("library.savedSearches.rename")}
          </button>
        </>
      }
    >
      <form id="saved-search-form" onSubmit={submit}>
        <div className="form-field">
          <label className="form-label" htmlFor="saved-search-name">
            {t("library.savedSearches.name")}
          </label>
          <input
            id="saved-search-name"
            className="input"
            value={name}
            maxLength={MAX_SEARCH_NAME}
            placeholder={t("library.savedSearches.namePlaceholder")}
            autoComplete="off"
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
          />
          {error ? <p className="form-error">{error}</p> : null}
        </div>
      </form>
    </Modal>
  );
}

type SavedSearchChipProps = {
  name: string;
  modified: boolean;
  onSave: () => void;
  onRename: () => void;
  onClear: () => void;
};

/** Compact chip in the filter bar announcing the active saved search. */
export function SavedSearchChip({ name, modified, onSave, onRename, onClear }: SavedSearchChipProps) {
  const { t } = useLocale();
  return (
    <span className="chip chip--saved">
      {t("library.savedSearches.chip", { name })}
      {modified ? <span className="chip-modified">{t("library.savedSearches.modified")}</span> : null}
      {modified ? (
        <button
          type="button"
          className="chip-x"
          onClick={onSave}
          title={t("library.savedSearches.updateTitle")}
          aria-label={t("library.savedSearches.updateAria")}
        >
          {t("library.savedSearches.updateShort")}
        </button>
      ) : null}
      <button
        type="button"
        className="chip-x"
        onClick={onRename}
        title={t("library.savedSearches.renameTitle")}
        aria-label={t("library.savedSearches.renameTitle")}
      >
        ✎
      </button>
      <button
        type="button"
        className="chip-x"
        onClick={onClear}
        title={t("library.savedSearches.clearTitle")}
        aria-label={t("library.savedSearches.clearTitle")}
      >
        ×
      </button>
    </span>
  );
}
