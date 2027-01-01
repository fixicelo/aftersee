import { sendMessage } from "../messaging";
import type { CaptureMediaMessage, MediaSnapshotResponse } from "../messaging";

/**
 * Local video-frame snapshots.
 *
 * Many short-video surfaces only publish short-lived blob: URLs (or no URL
 * at all). This helper grabs one small frame while the video is still on
 * screen; the bytes are then sent to the background worker for storage. It
 * never throws: adapters get `null` and keep their normal media behaviour.
 */

export interface VideoFrameOptions {
  maxWidth?: number;
  quality?: number;
  maxBytes?: number;
  /**
   * How long to wait for a story <video> to leave HAVE_NOTHING / HAVE_METADATA
   * and report frame dimensions before giving up. A ready video skips the
   * wait entirely. Pass 0 to capture immediately without waiting.
   */
  maxWaitMs?: number;
}

export interface VideoFrameSnapshot {
  key: string;
  bytes: Blob;
  mime: string;
}

export const SNAPSHOT_MAX_WIDTH = 1280;
export const SNAPSHOT_QUALITY = 0.72;
export const SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;
/**
 * A JS string survives chrome.runtime.sendMessage's JSON serialization; a Blob
 * does not (it arrives as `{}`). We encode the frame as base64 instead. With
 * the 2 MiB pre-encoding cap above, the largest possible data string is
 * ceil(2 MiB / 3) * 4 = 2,796,204 characters (~2.7 MB).
 */
export const SNAPSHOT_MAX_BASE64_CHARS = Math.ceil(SNAPSHOT_MAX_BYTES / 3) * 4;
/** Spread a byte chunk into String.fromCharCode without blowing the stack. */
const BASE64_INPUT_CHUNK = 0x8000;
/** Default readiness budget for a story video that is still warming up. */
export const SNAPSHOT_READY_WAIT_MS = 4_000;
export const SNAPSHOT_READY_POLL_MS = 250;

/** A frame can be drawn only after metadata loaded and dimensions are known. */
function frameReady(video: HTMLVideoElement): boolean {
  const width = Number(video.videoWidth || 0);
  const height = Number(video.videoHeight || 0);
  if (!(width > 0) || !(height > 0)) return false;
  const readyState = Number(video.readyState);
  return !Number.isFinite(readyState) || readyState >= 2;
}

/**
 * Poll a slow-to-load video until it can yield a frame or the budget runs out.
 * Only real media elements (which expose addEventListener) participate;
 * lightweight test doubles and detached objects fall through immediately.
 * Never throws.
 */
async function waitForReadyFrame(video: HTMLVideoElement, maxWaitMs: number): Promise<boolean> {
  if (!(maxWaitMs > 0)) return false;
  if (typeof video.addEventListener !== "function") return false;
  try {
    const deadline = Date.now() + maxWaitMs;
    while (!frameReady(video)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return frameReady(video);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, Math.min(SNAPSHOT_READY_POLL_MS, remaining));
      });
    }
    return true;
  } catch {
    return false;
  }
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/**
 * Encode bytes as standard base64 (no data: prefix). Chunked so a multi-MB
 * frame does not overflow the argument limit of String.fromCharCode.
 */
export function encodeSnapshotBase64(bytes: Uint8Array): string | null {
  try {
    if (!bytes || bytes.byteLength <= 0) return null;
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i += BASE64_INPUT_CHUNK) {
      const chunk = bytes.subarray(i, Math.min(i + BASE64_INPUT_CHUNK, bytes.byteLength));
      binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
  } catch {
    return null;
  }
}

/**
 * Decode the `capture/media` wire `data` string. Used by the background
 * message handler before rebuilding the Blob for putSnapshot. Rejects
 * malformed base64 and anything larger than the 2 MiB frame cap so a bad
 * message can never allocate an unbounded buffer. Never throws.
 */
export function decodeSnapshotBase64(data: unknown): Uint8Array | null {
  try {
    if (typeof data !== "string") return null;
    if (data.length <= 0 || data.length > SNAPSHOT_MAX_BASE64_CHARS) return null;
    if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    const binary = atob(data);
    if (binary.length <= 0) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Read a Blob as base64 for the JSON-safe `capture/media` wire message.
 * FileReader.readAsDataURL is the browser-native path; the chunked
 * arrayBuffer + btoa fallback keeps test/shim Blobs and unusual environments
 * working. Strips the `data:<mime>;base64,` prefix. Never throws.
 */
export async function blobToSnapshotBase64(blob: Blob): Promise<string | null> {
  try {
    if (!blob || typeof blob.size !== "number" || blob.size <= 0 || blob.size > SNAPSHOT_MAX_BYTES) {
      return null;
    }
    let dataUrl: string | null = null;
    if (typeof FileReader !== "undefined") {
      dataUrl = await new Promise<string | null>((resolve) => {
        try {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.onabort = () => resolve(null);
          reader.readAsDataURL(blob);
        } catch {
          resolve(null);
        }
      });
    }
    if (dataUrl) {
      const comma = dataUrl.indexOf(",");
      if (comma > 0 && /;base64$/i.test(dataUrl.slice(0, comma))) {
        const data = dataUrl.slice(comma + 1);
        if (data.length > 0 && data.length <= SNAPSHOT_MAX_BASE64_CHARS) return data;
      }
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.byteLength === 0) return null;
    return encodeSnapshotBase64(bytes);
  } catch {
    return null;
  }
}

/**
 * Rebuild the snapshot Blob from a `capture/media` wire message on the worker
 * side. The frame travels as base64 text (`data`); invalid or missing data
 * fails closed.
 */
export function snapshotBlobFromWire(message: {
  data?: unknown;
  mime?: unknown;
}): Blob | null {
  try {
    const mime = typeof message.mime === "string" && message.mime ? message.mime : "image/jpeg";
    if (typeof message.data === "string") {
      const bytes = decodeSnapshotBase64(message.data);
      if (!bytes || bytes.byteLength === 0) return null;
      return new Blob([bytes as unknown as BlobPart], { type: mime });
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A content-addressed key for snapshot bytes. Crypto Subtle is preferred;
 * the small FNV-1a fallback keeps dedupe useful in contexts where it is not
 * available (and is still a pure content hash, never a random id).
 */
export async function snapshotKey(bytes: Blob): Promise<string | null> {
  try {
    if (!bytes || typeof bytes.size !== "number" || bytes.size <= 0) return null;
    const buffer = await bytes.arrayBuffer();
    const subtle = typeof crypto !== "undefined" ? crypto.subtle : undefined;
    if (subtle && typeof subtle.digest === "function") {
      const digest = new Uint8Array(await subtle.digest("SHA-256", buffer));
      return `sha256-${toHex(digest)}`;
    }
    let hash = 0x811c9dc5;
    for (const byte of new Uint8Array(buffer)) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193);
    }
    return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
  } catch {
    return null;
  }
}

function drawImage(video: HTMLVideoElement, context: CanvasRenderingContext2D, width: number, height: number): boolean {
  try {
    context.drawImage(video, 0, 0, width, height);
    return true;
  } catch {
    // Tainted canvas (cross-origin video) or a frame that is not ready yet.
    return false;
  }
}

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      if (typeof canvas.toBlob !== "function") {
        resolve(null);
        return;
      }
      canvas.toBlob((value) => resolve(value), "image/jpeg", quality);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Draw one frame of `video` into a small canvas and encode it as JPEG.
 * Returns null when the frame has no dimensions, is not decodable yet, is
 * cross-origin tainted, or the result exceeds the hard size cap.
 */
export async function captureVideoFrame(
  video: HTMLVideoElement | null | undefined,
  options: VideoFrameOptions = {},
): Promise<{ bytes: Blob; mime: string } | null> {
  try {
    if (!video || typeof document === "undefined" || typeof window === "undefined") return null;
    if (!frameReady(video)) {
      const maxWaitMs = Math.max(0, Number(options.maxWaitMs ?? SNAPSHOT_READY_WAIT_MS) || 0);
      if (!(await waitForReadyFrame(video, maxWaitMs))) return null;
    }
    const sourceWidth = Number(video.videoWidth || 0);
    const sourceHeight = Number(video.videoHeight || 0);
    if (!(sourceWidth > 0) || !(sourceHeight > 0)) return null;
    const readyState = Number(video.readyState);
    if (Number.isFinite(readyState) && readyState < 2) return null;

    const maxWidth = Math.max(1, Math.floor(options.maxWidth ?? SNAPSHOT_MAX_WIDTH));
    const scale = Math.min(1, maxWidth / sourceWidth);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    if (!drawImage(video, context, width, height)) return null;

    const blob = await canvasBlob(canvas, options.quality ?? SNAPSHOT_QUALITY);
    if (!blob || blob.size <= 0) return null;
    if (blob.size > (options.maxBytes ?? SNAPSHOT_MAX_BYTES)) return null;
    return { bytes: blob, mime: blob.type || "image/jpeg" };
  } catch {
    return null;
  }
}

/**
 * Send snapshot bytes to the background worker and return the durable key
 * only when the store acknowledged the write. Fail-open: null on any error.
 */
export async function storeSnapshotBlob(blob: Blob | null | undefined): Promise<string | null> {
  try {
    if (!blob || blob.size <= 0 || blob.size > SNAPSHOT_MAX_BYTES) return null;
    const key = await snapshotKey(blob);
    if (!key) return null;
    const mime = blob.type || "image/jpeg";
    const data = await blobToSnapshotBase64(blob);
    if (!data) return null;
    const message: CaptureMediaMessage = {
      type: "capture/media",
      key,
      mime,
      data,
    };
    const response = await sendMessage<MediaSnapshotResponse>(message);
    if (!response || response.ok !== true) return null;
    return response.key || key;
  } catch {
    return null;
  }
}

/**
 * Convenience for adapters: draw a frame and persist it. Returns the key +
 * metadata on success, null if any step fails. Never throws.
 */
export async function snapshotVideoFrame(
  video: HTMLVideoElement | null | undefined,
  options: VideoFrameOptions = {},
): Promise<VideoFrameSnapshot | null> {
  try {
    const frame = await captureVideoFrame(video, options);
    if (!frame) return null;
    const key = await storeSnapshotBlob(frame.bytes);
    if (!key) return null;
    return { key, bytes: frame.bytes, mime: frame.mime };
  } catch {
    return null;
  }
}

/** Alias used by adapters that prefer a verb-first name. */
export const persistVideoSnapshot = snapshotVideoFrame;
