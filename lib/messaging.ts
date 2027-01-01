import { browser } from "wxt/browser";
import type { Platform, PostDraft, ProfileDraft } from "./types";
import type { CaptureHealthResponse, CaptureSelfTest } from "./capture/health";
import type { MessageKey } from "./i18n";

export type {
  CaptureFields,
  CaptureHealthMap,
  CaptureHealthResponse,
  CaptureSelfTest,
  PlatformHealth,
} from "./capture/health";

export interface CaptureResponse {
  created: number;
  updated: number;
  skipped: number;
}

export interface VisitInfo {
  count: number;
  lastVisit: number | null;
}

export interface PageCaptureResponse {
  ok: boolean;
  created?: number;
  updated?: number;
  skipped?: number;
  error?: string;
  /** Translation key for `error`, so the popup can follow the app locale. */
  errorKey?: MessageKey;
}

export interface AttentionResponse {
  attended: boolean;
}

export interface MediaSnapshotResponse {
  ok: boolean;
  key?: string;
}

/**
 * `capture/media` wire payload. `chrome.runtime.sendMessage` (and the
 * browser.runtime equivalent) JSON-serializes its argument, so a Blob field
 * arrives at the worker as `{}` and is lost. The frame therefore travels as a
 * base64 string instead:
 *
 *   { type: "capture/media", key, mime, data: "<base64 without a data: prefix>" }
 *
 * `captureVideoFrame` caps a frame at 2 MiB, which is at most
 * ceil(2 MiB / 3) * 4 = 2,796,204 base64 characters (~2.7 MB).
 */
export interface CaptureMediaMessage {
  type: "capture/media";
  key: string;
  mime: string;
  data: string;
}

export interface PostViewUpdate {
  id: string;
  ms: number;
  views?: number;
  /**
   * Latest dwell-qualified observation time. The background advances
   * `lastSeenAt` even when the draft write itself is throttled, and starts a
   * new encounter after the absence gap (`ENCOUNTER_GAP_MS`).
   */
  seenAt?: number;
}

export interface ProfileVisitMessage {
  draft: ProfileDraft;
  ms: number;
  newVisit?: boolean;
}

export type AfterseeMessage =
  | { type: "capture/batch"; items: PostDraft[] }
  | CaptureMediaMessage
  | { type: "capture/views"; items: PostViewUpdate[] }
  | { type: "capture/attention" }
  | { type: "capture/attention-changed"; attended: boolean }
  | { type: "capture/profile"; visit: ProfileVisitMessage }
  | { type: "capture/visit"; platform: Platform }
  | { type: "capture/health" }
  | { type: "capture/ping" }
  | { type: "capture/selftest"; tabId?: number }
  | { type: "capture/selection" }
  | { type: "capture/page"; tabId?: number }
  | { type: "ui/open-library"; postId?: string; since?: number }
  | { type: "db/stats" }
  | { type: "retention/run" }
  | { type: "ping" };

export type AfterseeResponse =
  | CaptureResponse
  | AttentionResponse
  | VisitInfo
  | { ok: true }
  | { posts: number; profiles: number }
  | { ok: true; removed: number }
  | PageCaptureResponse
  | { written: number }
  | { ok: true; profileId?: string }
  | CaptureHealthResponse
  | { ok: true; platform: Platform }
  | CaptureSelfTest
  | MediaSnapshotResponse
  | null;

/**
 * Send a message and swallow the "Extension context invalidated" error that
 * appears whenever the extension is reloaded while a tab is still open.
 */
export async function sendMessage<T = AfterseeResponse>(message: AfterseeMessage): Promise<T | null> {
  try {
    return (await browser.runtime.sendMessage(message)) as T;
  } catch (error) {
    if (error instanceof Error && /context invalidated|Receiving end does not exist/i.test(error.message)) {
      return null;
    }
    console.warn("[aftersee] message failed", message.type, error);
    return null;
  }
}
