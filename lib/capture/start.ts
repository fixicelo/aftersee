import type { PlatformAdapter } from "./adapter";
import { startCapture } from "./engine";
import { startProfileVisit } from "./visit";
import type { Platform } from "../types";

interface ContentContext {
  onInvalidated?: (callback: () => void) => void;
}

/**
 * One content-script bootstrap for every supported site: feed capture plus the
 * author-page reading-time tracker. Both respect the same platform switch.
 */
export function startPlatform(adapter: PlatformAdapter, ctx: ContentContext): void {
  const onInvalidated = (callback: () => void) => {
    if (typeof ctx.onInvalidated === "function") ctx.onInvalidated(callback);
  };
  startCapture(adapter, { onInvalidated });
  startProfileVisit(adapter.platform as Platform, { onInvalidated });
}
