import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { useLocale } from "@/lib/i18n";
import { formatCount } from "@/lib/time";
import { CloseIcon } from "@/lib/ui/icons";
import { MAX_TAG_LENGTH } from "@/lib/validate";
import { Modal } from "./Modal";

export type BulkTagChange = {
  /** Tags queued for every selected record. */
  add: string[];
  /** Tags shared by every selected record that should be removed from all of them. */
  remove: string[];
};

type BulkTagTarget = "posts" | "people";

type BulkTagDialogProps = {
  count: number;
  /** Every tag in the library, used for suggestions and canonical spelling. */
  availableTags: string[];
  /** Tags carried by every selected record; offered as one-click removals. */
  commonTags: string[];
  /** Which library record the selection belongs to. Defaults to posts. */
  target?: BulkTagTarget;
  /** Apply the change. Resolve true when the dialog can close. */
  onApply: (change: BulkTagChange) => Promise<boolean>;
  onClose: () => void;
};

function cleanTag(raw: string): string {
  return raw.trim().replace(/^#/, "").trim().slice(0, MAX_TAG_LENGTH);
}

/**
 * Selection-mode tag editor. Unlike the drawer's per-post editor, nothing is
 * written until "Apply changes": additions are staged as chips, and tags that
 * every selected record already carries can be marked for removal.
 */
export function BulkTagDialog({
  count,
  availableTags,
  commonTags,
  target = "posts",
  onApply,
  onClose,
}: BulkTagDialogProps) {
  const { t } = useLocale();
  const copy =
    target === "people"
      ? {
          title: t("library.people.bulkTag.title"),
          subtitle: t("library.people.bulkTag.subtitle", { count: formatCount(count) }),
          subtitleOne: t("library.people.bulkTag.subtitleOne"),
          addAria: t("library.people.bulkTag.addAria"),
          removeHint: t("library.people.bulkTag.removeHint"),
          noCommon: t("library.people.bulkTag.noCommon"),
          failed: t("library.people.bulkTag.failed"),
        }
      : {
          title: t("library.bulkTag.title"),
          subtitle: t("library.bulkTag.subtitle", { count: formatCount(count) }),
          subtitleOne: t("library.bulkTag.subtitleOne"),
          addAria: t("library.bulkTag.addAria"),
          removeHint: t("library.bulkTag.removeHint"),
          noCommon: t("library.bulkTag.noCommon"),
          failed: t("library.bulkTag.failed"),
        };
  const listId = useId();
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [addTags, setAddTags] = useState<string[]>([]);
  const [removeTags, setRemoveTags] = useState<string[]>([]);
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = cleanTag(draft);
  const needle = query.toLocaleLowerCase();
  const commonSet = new Set(commonTags);
  const addKeys = new Set(addTags.map((tag) => tag.toLocaleLowerCase()));
  const matches = availableTags
    .filter(
      (tag) =>
        !addKeys.has(tag.toLocaleLowerCase()) &&
        !commonSet.has(tag) &&
        (needle.length === 0 || tag.toLocaleLowerCase().includes(needle)),
    )
    .slice(0, 8);
  const tagExists =
    availableTags.some((tag) => tag.toLocaleLowerCase() === needle) ||
    addKeys.has(needle) ||
    commonSet.has(query);
  const choices: Array<{ tag: string; create: boolean }> = matches.map((tag) => ({ tag, create: false }));
  if (query.length > 0 && !tagExists) choices.push({ tag: query, create: true });
  const suggestionsOpen = focused && choices.length > 0;
  const active = suggestionsOpen && activeIndex >= 0 && activeIndex < choices.length ? activeIndex : -1;

  const addTag = (raw: string) => {
    const value = cleanTag(raw);
    setDraft("");
    setActiveIndex(-1);
    if (!value) return;
    const folded = value.toLocaleLowerCase();
    // Adding a tag undoes a queued removal of the same tag.
    setRemoveTags((current) => current.filter((tag) => tag.toLocaleLowerCase() !== folded));
    if (commonSet.has(value)) return;
    const existing = availableTags.find((tag) => tag.toLocaleLowerCase() === folded);
    const next = existing ?? value;
    setAddTags((current) =>
      current.some((tag) => tag.toLocaleLowerCase() === folded) ? current : [...current, next],
    );
  };

  const toggleRemove = (tag: string) => {
    setRemoveTags((current) =>
      current.includes(tag) ? current.filter((entry) => entry !== tag) : [...current, tag],
    );
    setAddTags((current) => current.filter((entry) => entry.toLocaleLowerCase() !== tag.toLocaleLowerCase()));
  };

  const apply = async () => {
    if (busy) return;
    const pendingAdd = [...addTags];
    let pendingRemove = removeTags;
    if (query.length > 0) {
      const folded = needle;
      pendingRemove = pendingRemove.filter((tag) => tag.toLocaleLowerCase() !== folded);
      const existing = availableTags.find((tag) => tag.toLocaleLowerCase() === folded);
      const next = existing ?? query;
      if (!commonSet.has(next)) pendingAdd.push(next);
    }
    if (pendingAdd.length === 0 && pendingRemove.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await onApply({ add: pendingAdd, remove: pendingRemove });
      if (!ok) setError(copy.failed);
    } catch {
      setError(copy.failed);
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void apply();
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (suggestionsOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActiveIndex((current) => {
        const total = choices.length;
        if (total === 0) return -1;
        if (current < 0 || current >= total) return event.key === "ArrowDown" ? 0 : total - 1;
        return event.key === "ArrowDown" ? (current + 1) % total : (current - 1 + total) % total;
      });
      return;
    }
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      const chosen = active >= 0 ? choices[active] : undefined;
      addTag(chosen?.tag ?? draft);
      return;
    }
    if (event.key === "Backspace" && draft.length === 0 && addTags.length > 0) {
      event.preventDefault();
      setAddTags((current) => current.slice(0, -1));
    }
  };

  const hasChange = addTags.length > 0 || removeTags.length > 0 || query.length > 0;

  return (
    <Modal
      title={copy.title}
      subtitle={count === 1 ? copy.subtitleOne : copy.subtitle}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            {t("library.common.cancel")}
          </button>
          <button
            type="submit"
            form="bulk-tag-form"
            className="btn btn-sm btn-primary"
            disabled={busy || !hasChange}
          >
            {busy ? t("library.common.saving") : t("library.bulkTag.apply")}
          </button>
        </>
      }
    >
      <form id="bulk-tag-form" className="sk-form bulk-tag-form" onSubmit={submit}>
        <div className="form-field">
          <label className="form-label" htmlFor={inputId}>
            {t("library.bulkTag.addLabel")}
          </label>
          <div className="bulk-tag-editor">
            <div className="tag-editor-list">
              {addTags.map((tag) => (
                <span className="tag tag--removable" key={tag}>
                  {tag}
                  <button
                    type="button"
                    onClick={() => setAddTags((current) => current.filter((entry) => entry !== tag))}
                    aria-label={t("library.bulkTag.unqueueAria", { tag })}
                    title={t("library.bulkTag.unqueueAria", { tag })}
                  >
                    <CloseIcon />
                  </button>
                </span>
              ))}
              <input
                id={inputId}
                className="tag-input"
                value={draft}
                placeholder={t("library.tag.add")}
                role="combobox"
                aria-expanded={suggestionsOpen}
                aria-controls={suggestionsOpen ? listId : undefined}
                aria-autocomplete="list"
                aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
                aria-label={copy.addAria}
                autoComplete="off"
                onFocus={() => setFocused(true)}
                onBlur={(event) => {
                  const related = event.relatedTarget;
                  // The suggestions panel is in normal flow, so removing it on
                  // focusout would shrink the centred modal before mouseup and
                  // make footer buttons miss the click. Let the click finish
                  // when focus moves elsewhere inside this dialog.
                  if (related instanceof Node && event.currentTarget.closest(".sk-modal")?.contains(related)) {
                    window.setTimeout(() => {
                      setFocused(false);
                      setActiveIndex(-1);
                    }, 0);
                    return;
                  }
                  setFocused(false);
                  setActiveIndex(-1);
                }}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setActiveIndex(-1);
                }}
                onKeyDown={onInputKeyDown}
              />
            </div>
            {suggestionsOpen ? (
              <div className="tag-suggestions" id={listId} role="listbox" aria-label={t("library.tag.suggestions")}>
                {choices.map((choice, index) => {
                  const isActive = index === active;
                  return (
                    <button
                      key={choice.create ? `create:${choice.tag}` : `tag:${choice.tag}`}
                      id={`${listId}-${index}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      tabIndex={-1}
                      className={`tag-suggestion${isActive ? " is-active" : ""}${choice.create ? " tag-suggestion--create" : ""}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => addTag(choice.tag)}
                    >
                      {choice.create ? t("library.tag.create", { tag: `#${choice.tag}` }) : `#${choice.tag}`}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
          <p className="form-hint">{t("library.bulkTag.addHint")}</p>
        </div>

        {commonTags.length > 0 ? (
          <div className="form-field">
            <span className="form-label">{t("library.bulkTag.removeLabel")}</span>
            <div className="bulk-tag-common">
              {commonTags.map((tag) => {
                const removing = removeTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    className={`tag bulk-tag-chip${removing ? " is-removing" : ""}`}
                    aria-pressed={removing}
                    aria-label={t("library.bulkTag.removeToggle", { tag })}
                    onClick={() => toggleRemove(tag)}
                  >
                    {tag}
                    <span aria-hidden="true">{removing ? "↺" : "×"}</span>
                  </button>
                );
              })}
            </div>
            <p className="form-hint">{copy.removeHint}</p>
          </div>
        ) : (
          <p className="form-hint">{copy.noCommon}</p>
        )}

        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
