import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/assets/base.css";
import "./library.css";
import Library from "./Library";
import { ErrorBoundary } from "./ErrorBoundary";
import { subscribe, t } from "@/lib/i18n";

// The static HTML title is English; keep the browser tab title in sync with the app language.
const syncTitle = () => {
  document.title = t("meta.libraryTitle");
};
syncTitle();
subscribe(syncTitle);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <Library />
    </ErrorBoundary>
  </StrictMode>,
);
