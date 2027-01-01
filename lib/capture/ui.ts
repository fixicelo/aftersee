import type { Platform } from "../types";

/**
 * The only in-page UI left is the opt-in debug inspector. It mounts on
 * Alt+Shift+D and is never shown during normal capture.
 */
function shadowHost(): { host: HTMLDivElement; root: ShadowRoot } {
  const host = document.createElement("div");
  host.setAttribute("data-aftersee-ui", "");
  const root = host.attachShadow({ mode: "open" });
  (document.body ?? document.documentElement).appendChild(host);
  return { host, root };
}

export interface HudStats {
  captured: number;
  skipped: number;
  queued: number;
  stored?: number;
  error?: string | null;
  items?: number;
  /** Last self-test's item-discovery summary (strategy, degraded, reasons). */
  discovery?: string;
}

/**
 * Alt+Shift+D opens a small capture inspector. It exists because selector
 * drift is the number-one failure mode of feed scrapers: when Meta ships a
 * new DOM, this panel makes the breakage obvious in seconds.
 */
export class DebugHud {
  private host: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private platform: Platform | null = null;
  private describe = "";
  private visible = false;
  private listening = false;
  private stats: HudStats = { captured: 0, skipped: 0, queued: 0 };

  mount(platform: Platform, describe: string): void {
    this.platform = platform;
    this.describe = describe;
    if (!this.host) this.build();
    if (!this.listening) {
      document.addEventListener("keydown", this.onKey);
      this.listening = true;
    }
  }

  private onKey = (event: KeyboardEvent): void => {
    if (event.altKey && event.shiftKey && event.code === "KeyD") {
      this.visible = !this.visible;
      if (this.host) this.host.style.display = this.visible ? "block" : "none";
    }
  };

  private build(): void {
    const { host, root } = shadowHost();
    this.host = host;
    host.dataset.afterseeUi = "hud";
    host.style.display = this.visible ? "block" : "none";

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .hud {
        position: fixed; right: 16px; bottom: 16px; z-index: 2147483000;
        width: 280px; background: #10100b; color: #d9e4d6;
        border: 1px solid #2c3327; border-radius: 10px; padding: 10px 12px;
        font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
        box-shadow: 0 10px 30px rgba(0,0,0,0.4);
      }
      .title { color: #f2eee2; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; font-size: 10px; margin-bottom: 6px; }
      .row { display: flex; justify-content: space-between; gap: 8px; }
      .value { color: #e8b778; }
      .error { margin-top: 6px; color: #e28b7a; word-break: break-word; }
      .hint { margin-top: 6px; color: #7d8a78; }
    `;
    root.appendChild(style);

    const box = document.createElement("div");
    box.className = "hud";

    const title = document.createElement("div");
    title.className = "title";
    title.textContent = "Aftersee · capture inspector";
    box.appendChild(title);

    // Build the inspector with DOM nodes rather than innerHTML so the HUD
    // passes the store linter's unsafe-assignment check.
    const addRow = (field: string, label: string): void => {
      const row = document.createElement("div");
      row.className = "row";
      const name = document.createElement("span");
      name.textContent = label;
      const value = document.createElement("span");
      value.className = "value";
      value.dataset.field = field;
      row.append(name, value);
      box.appendChild(row);
    };
    addRow("platform", "platform");
    addRow("items", "items in DOM");
    addRow("discovery", "discovery");
    addRow("captured", "captured");
    addRow("queued", "queued");
    addRow("stored", "stored");
    addRow("skipped", "skipped");

    const errorBox = document.createElement("div");
    errorBox.className = "error";
    errorBox.dataset.field = "error";
    box.appendChild(errorBox);

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = "Alt+Shift+D to toggle";
    box.appendChild(hint);

    root.appendChild(box);
    this.body = box;
    this.render();
  }

  update(stats: HudStats): void {
    this.stats = { ...this.stats, ...stats };
    this.render();
  }

  setError(message: string): void {
    this.stats.error = message;
    this.render();
  }

  private render(): void {
    if (!this.body) return;
    const set = (field: string, value: string) => {
      const node = this.body?.querySelector<HTMLElement>(`[data-field="${field}"]`);
      if (node) node.textContent = value;
    };
    set("platform", this.platform ?? "?");
    set("items", String(this.stats.items ?? 0));
    set("discovery", this.stats.discovery ?? "—");
    set("captured", String(this.stats.captured));
    set("queued", String(this.stats.queued));
    set("stored", String(this.stats.stored ?? 0));
    set("skipped", String(this.stats.skipped));
    const error = this.body.querySelector<HTMLElement>('[data-field="error"]');
    if (error) error.textContent = this.stats.error ? `! ${this.stats.error}` : "";
    this.body.title = this.describe;
  }

  unmount(): void {
    this.host?.remove();
    this.host = null;
    this.body = null;
    if (this.listening) document.removeEventListener("keydown", this.onKey);
    this.listening = false;
  }
}
