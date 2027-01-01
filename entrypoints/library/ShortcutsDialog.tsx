import { useLocale, type MessageKey } from "@/lib/i18n";
import { Modal } from "./Modal";

const SHORTCUTS: Array<{ labelKey: MessageKey; keys: string[] }> = [
  { labelKey: "library.shortcuts.focusSearch", keys: ["/"] },
  { labelKey: "library.shortcuts.focusSearch", keys: ["Ctrl", "K"] },
  { labelKey: "library.shortcuts.focusSearch", keys: ["⌘", "K"] },
  { labelKey: "library.shortcuts.nextPost", keys: ["j"] },
  { labelKey: "library.shortcuts.prevPost", keys: ["k"] },
  { labelKey: "library.shortcuts.openFocused", keys: ["Enter"] },
  { labelKey: "library.shortcuts.closeDrawer", keys: ["Esc"] },
  { labelKey: "library.shortcuts.toggleSaved", keys: ["s"] },
  { labelKey: "library.shortcuts.editTags", keys: ["t"] },
  { labelKey: "library.shortcuts.toggleSelect", keys: ["x"] },
  { labelKey: "library.shortcuts.layoutList", keys: ["1"] },
  { labelKey: "library.shortcuts.layoutExpanded", keys: ["2"] },
  { labelKey: "library.shortcuts.layoutCard", keys: ["3"] },
  { labelKey: "library.shortcuts.showSheet", keys: ["?"] },
];

const REPLAY_SHORTCUTS: Array<{ labelKey: MessageKey; keys: string[] }> = [
  { labelKey: "library.shortcuts.replayNext", keys: ["j"] },
  { labelKey: "library.shortcuts.replayPrev", keys: ["k"] },
  { labelKey: "library.shortcuts.replayAutoScroll", keys: ["Space"] },
  { labelKey: "library.shortcuts.replayOpenOriginal", keys: ["O"] },
  { labelKey: "library.replay.shortcutDayPrev", keys: ["["] },
  { labelKey: "library.replay.shortcutDayNext", keys: ["]"] },
  { labelKey: "library.shortcuts.replayExit", keys: ["Esc"] },
];

/** Keyboard shortcut reference, opened with "?". */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  return (
    <Modal
      title={t("library.shortcuts.title")}
      subtitle={t("library.shortcuts.subtitle")}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>
          {t("library.shortcuts.gotIt")}
        </button>
      }
    >
      <ul className="sk-kbd-list">
        {SHORTCUTS.map((shortcut) => (
          <li className="sk-kbd-row" key={`${shortcut.labelKey}-${shortcut.keys.join("+")}`}>
            <span className="sk-kbd-label">{t(shortcut.labelKey)}</span>
            <span className="sk-kbd-keys">
              {shortcut.keys.map((key) => (
                <kbd className="kbd" key={key}>
                  {key}
                </kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <h3 className="sk-kbd-group-title">{t("library.shortcuts.replayTitle")}</h3>
      <ul className="sk-kbd-list">
        {REPLAY_SHORTCUTS.map((shortcut) => (
          <li className="sk-kbd-row" key={`${shortcut.labelKey}-${shortcut.keys.join("+")}`}>
            <span className="sk-kbd-label">{t(shortcut.labelKey)}</span>
            <span className="sk-kbd-keys">
              {shortcut.keys.map((key) => (
                <kbd className="kbd" key={key}>
                  {key}
                </kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
