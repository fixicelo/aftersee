import {
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { useLocale } from "@/lib/i18n";

type ModalProps = {
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  wide?: boolean;
  children: ReactNode;
};

/**
 * Accessible dialog shell used by the collection / saved-search / shortcut UIs.
 * Focus moves to the first field on open, Tab is trapped inside the panel and
 * Escape (or a backdrop click) closes it.
 */
export function Modal({ title, subtitle, onClose, footer, wide, children }: ModalProps) {
  const { t } = useLocale();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.getClientRects().length > 0);
    const first = focusables()[0];
    (first ?? panel)?.focus();

    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const items = focusables();
      if (items.length === 0) return;
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === firstItem || active === panel)) {
        event.preventDefault();
        lastItem?.focus();
      } else if (!event.shiftKey && active === lastItem) {
        event.preventDefault();
        firstItem?.focus();
      }
    }

    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, []);

  return (
    <div
      className="sk-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`sk-modal${wide ? " sk-modal--wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sk-modal-title"
        tabIndex={-1}
      >
        <div className="sk-modal-head">
          <div>
            <h2 className="sk-modal-title" id="sk-modal-title">
              {title}
            </h2>
            {subtitle ? <p className="sk-modal-sub">{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("library.modal.close")}>
            ×
          </button>
        </div>
        <div className="sk-modal-body">{children}</div>
        {footer ? <div className="sk-modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}
