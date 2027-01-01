import { Component, type ReactNode } from "react";
import { browser } from "wxt/browser";
import { useLocale } from "@/lib/i18n";

/**
 * A single malformed record must never blank the archive. Import validation
 * prevents bad data, and this boundary keeps the rest of the library reachable
 * if a render assumption is still violated.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return <ErrorFallback error={this.state.error} />;
  }
}

function ErrorFallback({ error }: { error: Error }) {
  const { t } = useLocale();
  return (
    <div className="empty">
      <h1 className="empty-title">{t("library.boundary.title")}</h1>
      <p className="muted">{t("library.boundary.body")}</p>
      <pre className="error-detail">{error.message}</pre>
      <div className="empty-actions">
        <button className="btn btn-primary" onClick={() => window.location.reload()}>
          {t("library.boundary.reload")}
        </button>
        <a className="btn" href={browser.runtime.getURL("/options.html")} target="_blank" rel="noreferrer">
          {t("library.boundary.openSettings")}
        </a>
      </div>
    </div>
  );
}
