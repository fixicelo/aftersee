import { useId, useMemo, useState, type FormEvent } from "react";
import type { Collection } from "@/lib/types";
import { MAX_COLLECTION_NAME } from "@/lib/collections";
import { useLocale } from "@/lib/i18n";
import { BookmarkIcon, CheckIcon, CloseIcon, TrashIcon } from "@/lib/ui/icons";
import { Modal } from "./Modal";

export type CollectionOrder = "collection" | "newest";

type SidebarCollectionsProps = {
  collections: Collection[];
  counts: Map<string, number>;
  activeCollectionId: string | null;
  onOpen: (collection: Collection) => void;
  onRename: (collection: Collection) => void;
  onDelete: (collection: Collection) => void;
  onCreate: () => void;
};

/** Sidebar section listing collections with their live post counts. */
export function SidebarCollections({
  collections,
  counts,
  activeCollectionId,
  onOpen,
  onRename,
  onDelete,
  onCreate,
}: SidebarCollectionsProps) {
  const { t } = useLocale();
  return (
    <div className="side-section side-section--collections">
      <div className="side-section-head">
        <h2 className="side-section-title">{t("library.collections.title")}</h2>
        <button
          type="button"
          className="icon-btn side-add-btn"
          onClick={onCreate}
          title={t("library.collections.new")}
          aria-label={t("library.collections.new")}
        >
          +
        </button>
      </div>
      {collections.length === 0 ? null : (
        <ul className="side-list">
          {collections.map((collection) => {
            const active = collection.id === activeCollectionId;
            return (
              <li key={collection.id} className={`side-list-item${active ? " is-active" : ""}`}>
                <button
                  type="button"
                  className="side-list-btn"
                  onClick={() => onOpen(collection)}
                  aria-current={active ? "true" : undefined}
                >
                  <span className="side-list-name">{collection.name}</span>
                  <span className="side-list-count">{counts.get(collection.id) ?? collection.postIds.length}</span>
                </button>
                <span className="side-list-actions">
                  <button
                    type="button"
                    className="icon-btn side-row-btn"
                    onClick={() => onRename(collection)}
                    title={t("library.collections.rename")}
                    aria-label={t("library.collections.renameAria", { name: collection.name })}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="icon-btn side-row-btn is-danger"
                    onClick={() => onDelete(collection)}
                    title={t("library.collections.delete")}
                    aria-label={t("library.collections.deleteAria", { name: collection.name })}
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

type CollectionPickerProps = {
  collections: Collection[];
  selectedPostIds: string[];
  onToggle: (collection: Collection, member: boolean) => void;
  onCreate: (name: string) => Promise<boolean>;
  onClose: () => void;
};

type CollectionComboboxProps = {
  collections: Collection[];
  postId: string;
  onToggle: (collection: Collection, member: boolean) => void;
  onCreate: (name: string) => Promise<boolean>;
};

/**
 * Tag-editor-style picker for the drawer's 合集 cell: current members are
 * removable chips, and the field searches collections or offers to create one.
 */
export function CollectionCombobox({
  collections,
  postId,
  onToggle,
  onCreate,
}: CollectionComboboxProps) {
  const { t } = useLocale();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [creating, setCreating] = useState(false);
  const listId = useId();
  const members = collections.filter((collection) => collection.postIds.includes(postId));
  const queryText = query.trim().slice(0, MAX_COLLECTION_NAME);
  const needle = queryText.toLocaleLowerCase();
  const matches = collections
    .filter(
      (collection) =>
        needle.length === 0 || collection.name.toLocaleLowerCase().includes(needle),
    )
    .slice(0, 8);
  const exactMatch = collections.some(
    (collection) => collection.name.trim().toLocaleLowerCase() === needle,
  );
  const choices: Array<{ collection?: Collection; name: string }> = matches.map((collection) => ({
    collection,
    name: collection.name,
  }));
  if (needle.length > 0 && !exactMatch) choices.push({ name: queryText });
  const suggestionsOpen = focused && choices.length > 0;
  const activeChoice =
    suggestionsOpen && activeIndex >= 0 && activeIndex < choices.length ? activeIndex : -1;

  async function choose(choice: { collection?: Collection; name: string }) {
    if (choice.collection) {
      onToggle(choice.collection, choice.collection.postIds.includes(postId));
      setQuery("");
      setActiveIndex(-1);
      return;
    }
    if (creating) return;
    setCreating(true);
    try {
      const created = await onCreate(choice.name);
      if (created) {
        setQuery("");
        setActiveIndex(-1);
      }
    } finally {
      setCreating(false);
    }
  }

  return (
    <div
      className="dw-collection-combo"
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        setFocused(false);
        setActiveIndex(-1);
      }}
    >
      <div className="dw-collection-row">
        {members.map((collection) => (
          <span className="dw-tag dw-collection-chip" key={collection.id}>
            {collection.name}
            <button
              type="button"
              onClick={() => onToggle(collection, true)}
              aria-label={t("library.collections.comboRemove", { name: collection.name })}
              title={t("library.collections.comboRemove", { name: collection.name })}
            >
              <CloseIcon />
            </button>
          </span>
        ))}
        <input
          className="tag-input dw-tag-input dw-collection-input"
          value={query}
          placeholder={t("library.collections.comboPlaceholder")}
          role="combobox"
          aria-label={t("library.collections.comboAria")}
          aria-expanded={suggestionsOpen}
          aria-controls={suggestionsOpen ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={activeChoice >= 0 ? `${listId}-${activeChoice}` : undefined}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value);
            setFocused(true);
            setActiveIndex(-1);
          }}
          onFocus={() => setFocused(true)}
          onKeyDown={(event) => {
            if (suggestionsOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              setActiveIndex((current) => {
                if (current < 0 || current >= choices.length) {
                  return event.key === "ArrowDown" ? 0 : choices.length - 1;
                }
                return event.key === "ArrowDown"
                  ? (current + 1) % choices.length
                  : (current - 1 + choices.length) % choices.length;
              });
              return;
            }
            if (event.key === "Enter" && suggestionsOpen) {
              event.preventDefault();
              const choice = activeChoice >= 0 ? choices[activeChoice] : choices[0];
              if (choice) void choose(choice);
            }
          }}
        />
      </div>
      {suggestionsOpen ? (
        <div
          className="tag-suggestions dw-tag-suggestions dw-collection-suggestions"
          id={listId}
          role="listbox"
          aria-label={t("library.collections.pickerGroupAria")}
        >
          {choices.map((choice, index) => {
            const member = choice.collection?.postIds.includes(postId) ?? false;
            return (
              <button
                key={choice.collection ? `collection:${choice.collection.id}` : `create:${choice.name}`}
                id={`${listId}-${index}`}
                type="button"
                role="option"
                aria-selected={index === activeChoice}
                tabIndex={-1}
                disabled={creating && !choice.collection}
                className={`tag-suggestion dw-collection-suggestion${index === activeChoice ? " is-active" : ""}${!choice.collection ? " tag-suggestion--create" : ""}${member ? " is-member" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => void choose(choice)}
              >
                {choice.collection ? (
                  <>
                    <span className="dw-collection-check" aria-hidden="true">
                      {member ? "✓" : ""}
                    </span>
                    <span className="dw-collection-name">{choice.name}</span>
                    <span className="dw-collection-count">{choice.collection.postIds.length}</span>
                  </>
                ) : (
                  t("library.collections.comboCreate", { name: choice.name })
                )}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Modal that adds/removes the current selection from any collection. */
export function CollectionPicker({
  collections,
  selectedPostIds,
  onToggle,
  onCreate,
  onClose,
}: CollectionPickerProps) {
  const { t } = useLocale();
  const [draftName, setDraftName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const selectedIds = useMemo(() => new Set(selectedPostIds), [selectedPostIds]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draftName.trim();
    if (!name) {
      setError(t("library.collections.nameRequired"));
      return;
    }
    if (name.length > MAX_COLLECTION_NAME) {
      setError(t("library.collections.nameTooLong", { max: MAX_COLLECTION_NAME }));
      return;
    }
    setCreating(true);
    try {
      const created = await onCreate(name);
      if (created) {
        setDraftName("");
        setError(null);
      } else {
        setError(t("library.collections.limitReached"));
      }
    } finally {
      setCreating(false);
    }
  }

  return (
    <Modal
      title={
        selectedPostIds.length === 1
          ? t("library.collections.pickerTitleOne")
          : t("library.collections.pickerTitleMany", { count: selectedPostIds.length })
      }
      subtitle={t("library.collections.pickerSubtitle")}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-sm" onClick={onClose}>
          {t("library.common.done")}
        </button>
      }
    >
      {collections.length === 0 ? (
        <p className="form-hint">{t("library.collections.pickerEmpty")}</p>
      ) : (
        <div className="picker-list" role="group" aria-label={t("library.collections.pickerGroupAria")}>
          {collections.map((collection) => {
            const memberCount = collection.postIds.reduce(
              (sum, id) => (selectedIds.has(id) ? sum + 1 : sum),
              0,
            );
            const member = selectedPostIds.length > 0 && memberCount === selectedPostIds.length;
            return (
              <button
                key={collection.id}
                type="button"
                className={`picker-item${member ? " is-member" : ""}`}
                aria-pressed={member}
                onClick={() => onToggle(collection, member)}
              >
                <span className="picker-check">{member ? <CheckIcon /> : null}</span>
                <span className="picker-name">{collection.name}</span>
                {memberCount > 0 && !member ? (
                  <span className="picker-count">{t("library.collections.alreadyIn", { count: memberCount })}</span>
                ) : null}
                <span className="picker-count">{collection.postIds.length}</span>
              </button>
            );
          })}
        </div>
      )}
      <form className="picker-create" onSubmit={create}>
        <div className="form-field">
          <label className="form-label" htmlFor="collection-picker-new">
            {t("library.collections.new")}
          </label>
          <input
            id="collection-picker-new"
            className="input"
            value={draftName}
            maxLength={MAX_COLLECTION_NAME}
            placeholder={t("library.collections.namePlaceholder")}
            onChange={(event) => {
              setDraftName(event.target.value);
              if (error) setError(null);
            }}
          />
          {error ? <p className="form-error">{error}</p> : null}
        </div>
        <button type="submit" className="btn btn-sm" disabled={creating}>
          {creating ? t("library.collections.creating") : t("library.collections.create")}
        </button>
      </form>
    </Modal>
  );
}

type CollectionCreateDialogProps = {
  defaultName?: string;
  defaultDescription?: string;
  onClose: () => void;
  onCreate: (name: string, description: string) => Promise<boolean>;
};

/** Create dialog for a brand-new collection (name required, description optional). */
export function CollectionCreateDialog({
  defaultName = "",
  defaultDescription = "",
  onClose,
  onCreate,
}: CollectionCreateDialogProps) {
  const { t } = useLocale();
  const [name, setName] = useState(defaultName);
  const [description, setDescription] = useState(defaultDescription);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("library.collections.nameRequired"));
      return;
    }
    if (trimmed.length > MAX_COLLECTION_NAME) {
      setError(t("library.collections.nameTooLong", { max: MAX_COLLECTION_NAME }));
      return;
    }
    setSaving(true);
    try {
      const created = await onCreate(trimmed, description.trim());
      if (created) onClose();
      else setError(t("library.collections.limitReached"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={t("library.collections.createTitle")}
      subtitle={t("library.collections.createSubtitle")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            {t("library.common.cancel")}
          </button>
          <button type="submit" form="collection-create-form" className="btn btn-sm btn-primary" disabled={saving}>
            {saving ? t("library.collections.creating") : t("library.collections.createSubmit")}
          </button>
        </>
      }
    >
      <form id="collection-create-form" onSubmit={submit} className="sk-form">
        <div className="form-field">
          <label className="form-label" htmlFor="collection-create-name">
            {t("library.collections.name")}
          </label>
          <input
            id="collection-create-name"
            className="input"
            value={name}
            maxLength={MAX_COLLECTION_NAME}
            placeholder={t("library.collections.namePlaceholder")}
            autoComplete="off"
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="collection-create-description">
            {t("library.collections.description")} <span className="form-hint">{t("library.collections.optional")}</span>
          </label>
          <textarea
            id="collection-create-description"
            className="input form-textarea"
            value={description}
            placeholder={t("library.collections.createPlaceholder")}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

type CollectionEditDialogProps = {
  collection: Collection;
  onClose: () => void;
  onSave: (name: string, description: string) => Promise<boolean>;
};

/** Rename / re-describe an existing collection. */
export function CollectionEditDialog({ collection, onClose, onSave }: CollectionEditDialogProps) {
  const { t } = useLocale();
  const [name, setName] = useState(collection.name);
  const [description, setDescription] = useState(collection.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("library.collections.nameRequired"));
      return;
    }
    setSaving(true);
    try {
      const saved = await onSave(trimmed, description.trim());
      if (saved) onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={t("library.collections.editTitle")}
      subtitle={
        collection.postIds.length === 1
          ? t("library.collections.keptOne")
          : t("library.collections.keptMany", { count: collection.postIds.length })
      }
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            {t("library.common.cancel")}
          </button>
          <button type="submit" form="collection-edit-form" className="btn btn-sm btn-primary" disabled={saving}>
            {saving ? t("library.common.saving") : t("library.common.save")}
          </button>
        </>
      }
    >
      <form id="collection-edit-form" onSubmit={submit} className="sk-form">
        <div className="form-field">
          <label className="form-label" htmlFor="collection-edit-name">
            {t("library.collections.name")}
          </label>
          <input
            id="collection-edit-name"
            className="input"
            value={name}
            maxLength={MAX_COLLECTION_NAME}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="collection-edit-description">
            {t("library.collections.description")} <span className="form-hint">{t("library.collections.optional")}</span>
          </label>
          <textarea
            id="collection-edit-description"
            className="input form-textarea"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

type CollectionBannerProps = {
  collection: Collection;
  /** Posts from this collection that are currently visible (after search/filters). */
  foundCount: number;
  /** Posts from this collection that still exist in the library. */
  keptCount: number;
  order: CollectionOrder;
  onOrder: (order: CollectionOrder) => void;
  onClose: () => void;
};

/** Banner shown while the library is scoped to a collection. */
export function CollectionBanner({ collection, foundCount, keptCount, order, onOrder, onClose }: CollectionBannerProps) {
  const { t } = useLocale();
  // Missing = deleted from the library, not merely hidden by a filter or search.
  // Kept = still in the library; "shown" appears only when narrowing hides some.
  const missing = Math.max(0, collection.postIds.length - keptCount);
  const kept =
    keptCount === 1
      ? t("library.collections.keptOne")
      : t("library.collections.keptMany", { count: keptCount });
  return (
    <div className="collection-banner" role="status">
      <div className="collection-banner-main">
        <span className="badge">{t("library.collections.badge")}</span>
        <span className="collection-banner-title">{collection.name}</span>
        <span className="form-hint">
          {kept}
          {missing > 0 ? ` · ${t("library.collections.missing", { count: missing })}` : ""}
          {foundCount !== keptCount ? ` · ${t("library.collections.showing", { count: foundCount })}` : ""}
        </span>
      </div>
      <div className="collection-banner-actions">
        <div className="ui-segmented" role="group" aria-label={t("library.collections.orderAria")}>
          <button
            type="button"
            className={order === "newest" ? "is-active" : ""}
            aria-pressed={order === "newest"}
            onClick={() => onOrder("newest")}
          >
            {t("library.collections.orderNewest")}
          </button>
          <button
            type="button"
            className={order === "collection" ? "is-active" : ""}
            aria-pressed={order === "collection"}
            onClick={() => onOrder("collection")}
          >
            {t("library.collections.orderCollection")}
          </button>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
          {t("library.collections.exit")}
        </button>
      </div>
    </div>
  );
}

type CollectionEmptyStateProps = {
  collection: Collection;
  /** Posts of this collection that still exist in the library. */
  keptCount: number;
  /** True when a search query or filter is narrowing the collection. */
  narrowed: boolean;
  onExit: () => void;
  onClearFilters?: () => void;
};

/**
 * Empty state for a collection scope with nothing to show. The generic
 * "Nothing matches those filters" state is misleading when the collection
 * itself is empty or its posts were deleted, and "Clear everything" throws
 * away unrelated search/filter state. This explains which case applies and
 * offers to leave the collection instead.
 */
export function CollectionEmptyState({
  collection,
  keptCount,
  narrowed,
  onExit,
  onClearFilters,
}: CollectionEmptyStateProps) {
  const { t } = useLocale();
  const total = collection.postIds.length;
  const missing = Math.max(0, total - keptCount);
  const inLibrary = Math.max(0, Math.min(total, keptCount));
  const name = collection.name;
  const plural = (count: number) =>
    count === 1
      ? t("library.collections.postOne")
      : t("library.collections.postMany", { count });

  let title: string;
  let body: string;
  if (total === 0) {
    title = narrowed ? t("library.collections.searchEmptyTitle", { name }) : t("library.collections.emptyTitle", { name });
    body = narrowed ? t("library.collections.emptyNarrowed", { name }) : t("library.collections.emptyBody");
  } else if (inLibrary === 0) {
    // Nothing to clear: every post in the collection was deleted from the
    // library, so the honest state is "gone" even while search/filters are on.
    title = t("library.collections.goneTitle", { name });
    body =
      total === 1
        ? t("library.collections.goneBodyOne")
        : t("library.collections.goneBodyMany", { count: total });
  } else if (narrowed) {
    title = t("library.collections.searchEmptyTitle", { name });
    body =
      missing > 0
        ? t("library.collections.narrowedBodyMissing", {
            name,
            posts: plural(total),
            missing,
          })
        : t("library.collections.narrowedBody", { name, posts: plural(total) });
  } else {
    // Defensive: nothing is "gone" and the collection is not empty, so the
    // only honest explanation is that narrowing hid the remaining posts.
    title = t("library.collections.searchEmptyTitle", { name });
    body = t("library.collections.narrowedBody", { name, posts: plural(total) });
  }

  const canClear = narrowed && inLibrary > 0 && Boolean(onClearFilters);

  return (
    <div className="empty empty--collection" role="status">
      <span className="empty-icon" aria-hidden="true">
        <BookmarkIcon />
      </span>
      <h2 className="empty-title">{title}</h2>
      <p className="empty-copy muted">{body}</p>
      <div className="empty-actions">
        {canClear ? (
          <button type="button" className="btn btn-primary" onClick={onClearFilters}>
            {t("library.collections.clearFilters")}
          </button>
        ) : null}
        <button
          type="button"
          className={canClear ? "btn" : "btn btn-primary"}
          onClick={onExit}
        >
          {t("library.collections.exit")}
        </button>
      </div>
    </div>
  );
}
