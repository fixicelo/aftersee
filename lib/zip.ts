/**
 * A tiny, dependency-free ZIP writer (and a small reader for importing it)
 * for the "Everything" archive.
 *
 * Why hand-roll it: the extension has no runtime dependencies beyond React, and
 * the only thing we need is a portable text archive the user can open with any
 * unzip tool. Files are STORE-only (no compression): post text is already small
 * and compressing would mean shipping a deflate implementation.
 *
 * What this writer emits, per the ZIP appnote (PKWARE APPNOTE 6.3):
 *
 *   [local file header + file name + data] × entry count
 *   [central directory header + file name] × entry count
 *   [end of central directory record]
 *
 * Every entry sets general-purpose bit 11 (0x0800), so non-ASCII file names are
 * read as UTF-8. Timestamps use DOS date/time (local clock, two-second
 * resolution). There is no ZIP64 support, so each entry and the archive as a
 * whole must stay below 4 GiB — irrelevant for text archives, but honest.
 *
 * Browser-only: parts are `string | Uint8Array | Blob` and the result is a
 * `Blob`. No Buffer, no fs, no streaming APIs.
 */

export type ZipPartData = string | Uint8Array | Blob;

export interface ZipPart {
  /** Path inside the archive, e.g. `posts/<YYYY-MM-DD>-facebook-1.md`. */
  name: string;
  data: ZipPartData;
  /** Last-modified time. Defaults to now; clamped to 1980 for DOS time. */
  mtime?: Date;
}

/** General-purpose flag bit 11: file name is UTF-8. */
const FLAG_UTF8 = 0x0800;
/** Version 2.0 — supported by every unzip tool that matters. */
const VERSION = 20;
const COMPRESSION_STORE = 0;
const LOCAL_HEADER_SIG = 0x04034b50;
const CENTRAL_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const U32_MAX = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/** Standard CRC-32 (poly 0xEDB88320). Empty input returns 0. */
export function crc32(bytes: Uint8Array, seed = 0): number {
  let crc = (seed ^ 0xffffffff) >>> 0;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = ((crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[index]!) & 0xff]!) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** UTF-8 encode even in workers without TextEncoder. */
export function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text);
  const out: number[] = [];
  for (const char of text) {
    let code = char.codePointAt(0) ?? 0;
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

/** Read a Blob as bytes, with a FileReader fallback when `arrayBuffer` is absent. */
export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the archive blob."));
    reader.onload = () => {
      const result = reader.result;
      if (result instanceof ArrayBuffer) resolve(new Uint8Array(result));
      else reject(new Error("Could not read the archive blob."));
    };
    reader.readAsArrayBuffer(blob);
  });
}

interface ZipTiming {
  time: number;
  date: number;
}

/**
 * DOS date/time: date = yyyyyyym mmmddddd, time = hhhhhmmmmmmsssss where the
 * seconds field is divided by two. Years are clamped to the representable
 * 1980–2107 range instead of wrapping into nonsense.
 */
export function dosDateTime(mtime: Date = new Date()): ZipTiming {
  const year = Math.min(2107, Math.max(1980, mtime.getFullYear()));
  const month = Math.min(12, Math.max(1, mtime.getMonth() + 1));
  const day = Math.min(31, Math.max(1, mtime.getDate()));
  const hours = Math.min(23, Math.max(0, mtime.getHours()));
  const minutes = Math.min(59, Math.max(0, mtime.getMinutes()));
  const seconds = Math.min(59, Math.max(0, mtime.getSeconds()));
  return {
    time: (hours << 11) | (minutes << 5) | (seconds >> 1),
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

async function partBytes(data: ZipPartData): Promise<Uint8Array> {
  if (typeof data === "string") return utf8Bytes(data);
  if (data instanceof Uint8Array) return data;
  return readBlobBytes(data);
}

function writeU16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value & 0xffff, true);
}

function writeU32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

interface StagedEntry {
  nameBytes: Uint8Array;
  /** Small parts are kept as bytes; Blob parts stay a Blob and are streamed into the output. */
  bytes: Uint8Array | null;
  blob: Blob | null;
  size: number;
  crc: number;
  time: number;
  date: number;
  offset: number;
}

/** Read Blob parts in bounded slices so CRC does not materialise a whole archive entry. */
const STREAM_CHUNK = 4 * 1024 * 1024;

async function crc32Blob(blob: Blob): Promise<number> {
  let crc = 0;
  for (let offset = 0; offset < blob.size; offset += STREAM_CHUNK) {
    const bytes = await readBlobBytes(blob.slice(offset, Math.min(blob.size, offset + STREAM_CHUNK)));
    crc = crc32(bytes, crc);
  }
  return crc;
}

/**
 * Build the archive. String/Uint8Array parts are staged as bytes; Blob parts
 * (like the big `archive.json`) are CRC'd in bounded chunks and then embedded
 * as a Blob reference, so a huge entry is never copied into a second
 * full-size Uint8Array. The output is one Blob the download helper can hand to
 * Chrome without another full copy as a string.
 */
export async function buildZip(parts: ZipPart[], now: Date = new Date()): Promise<Blob> {
  if (parts.length > 0xffff) {
    throw new Error("A ZIP archive can hold at most 65,535 files.");
  }

  const staged: StagedEntry[] = [];
  let offset = 0;

  for (const part of parts) {
    if (!part.name) throw new Error("A ZIP entry needs a file name.");
    const nameBytes = utf8Bytes(part.name);
    if (nameBytes.length > 0xffff) {
      throw new Error("A ZIP entry name is too long (max 65,535 bytes).");
    }
    const timing = dosDateTime(part.mtime ?? now);
    let bytes: Uint8Array | null = null;
    let blob: Blob | null = null;
    let size: number;
    let crc: number;
    if (part.data instanceof Blob) {
      blob = part.data;
      size = blob.size;
      crc = await crc32Blob(blob);
    } else {
      bytes = await partBytes(part.data);
      size = bytes.length;
      crc = crc32(bytes);
    }
    if (size > U32_MAX || offset + 30 + nameBytes.length + size > U32_MAX) {
      throw new Error("The archive is too large for a ZIP without ZIP64.");
    }
    staged.push({
      nameBytes,
      bytes,
      blob,
      size,
      crc,
      time: timing.time,
      date: timing.date,
      offset,
    });
    offset += 30 + nameBytes.length + size;
  }

  const chunks: BlobPart[] = [];

  for (const entry of staged) {
    const header = new Uint8Array(30 + entry.nameBytes.length);
    const view = new DataView(header.buffer);
    writeU32(view, 0, LOCAL_HEADER_SIG);
    writeU16(view, 4, VERSION);
    writeU16(view, 6, FLAG_UTF8);
    writeU16(view, 8, COMPRESSION_STORE);
    writeU16(view, 10, entry.time);
    writeU16(view, 12, entry.date);
    writeU32(view, 14, entry.crc);
    writeU32(view, 18, entry.size);
    writeU32(view, 22, entry.size);
    writeU16(view, 26, entry.nameBytes.length);
    writeU16(view, 28, 0);
    header.set(entry.nameBytes, 30);
    // The Uint8Array cast keeps the buffer type explicit:
    // TS 5.7 types Uint8Array's buffer as ArrayBufferLike, while Blob accepts
    // an ArrayBuffer-backed view (which every Uint8Array we build/read is).
    chunks.push(header, entry.blob ?? (entry.bytes! as unknown as BlobPart));
  }

  const centralOffset = offset;
  let centralSize = 0;

  for (const entry of staged) {
    const header = new Uint8Array(46 + entry.nameBytes.length);
    const view = new DataView(header.buffer);
    writeU32(view, 0, CENTRAL_HEADER_SIG);
    // Version made by: 2.0 on MS-DOS/Windows hosts (high byte 0).
    writeU16(view, 4, VERSION);
    writeU16(view, 6, VERSION);
    writeU16(view, 8, FLAG_UTF8);
    writeU16(view, 10, COMPRESSION_STORE);
    writeU16(view, 12, entry.time);
    writeU16(view, 14, entry.date);
    writeU32(view, 16, entry.crc);
    writeU32(view, 20, entry.size);
    writeU32(view, 24, entry.size);
    writeU16(view, 28, entry.nameBytes.length);
    writeU16(view, 30, 0); // extra field length
    writeU16(view, 32, 0); // file comment length
    writeU16(view, 34, 0); // disk number start
    writeU16(view, 36, 0); // internal attributes
    writeU32(view, 38, 0); // external attributes
    writeU32(view, 42, entry.offset);
    header.set(entry.nameBytes, 46);
    chunks.push(header);
    centralSize += header.length;
  }

  if (centralOffset + centralSize + 22 > U32_MAX) {
    throw new Error("The archive is too large for a ZIP without ZIP64.");
  }

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  writeU32(eocdView, 0, EOCD_SIG);
  writeU16(eocdView, 4, 0); // disk number
  writeU16(eocdView, 6, 0); // disk with central directory
  writeU16(eocdView, 8, staged.length);
  writeU16(eocdView, 10, staged.length);
  writeU32(eocdView, 12, centralSize);
  writeU32(eocdView, 16, centralOffset);
  writeU16(eocdView, 20, 0); // archive comment length
  chunks.push(eocd);

  return new Blob(chunks, { type: "application/zip" });
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

export interface ZipDirectoryEntry {
  name: string;
  /** 0 = stored, 8 = deflate. */
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

export const ZIP_INVALID_MESSAGE = "That .zip file is not a valid Aftersee archive.";

/** ZIP magic: either a local file header or an empty archive's EOCD record. */
export function isZipBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06) ||
    (bytes[2] === 0x07 && bytes[3] === 0x08)
  );
}

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function ensureRange(bytes: Uint8Array, offset: number, length: number): void {
  if (
    !Number.isInteger(offset) ||
    !Number.isInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > bytes.length
  ) {
    throw new Error(ZIP_INVALID_MESSAGE);
  }
}

/**
 * Read the central directory of a STORE or DEFLATE ZIP without loading any
 * entry data. Only single-disk, non-ZIP64 archives are supported — the shape
 * browser downloads and Aftersee's own writer produce. Throws a plain
 * message on anything malformed.
 */
export function readZipDirectory(bytes: Uint8Array): ZipDirectoryEntry[] {
  if (!isZipBytes(bytes) || bytes.length < 22) throw new Error(ZIP_INVALID_MESSAGE);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // EOCD is at the end, after an optional comment of up to 65,535 bytes.
  let eocd = -1;
  const earliest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= earliest; offset -= 1) {
    if (u32(view, offset) !== EOCD_SIG) continue;
    const commentLength = u16(view, offset + 20);
    if (offset + 22 + commentLength === bytes.length) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error(ZIP_INVALID_MESSAGE);

  if (u16(view, eocd + 4) !== 0 || u16(view, eocd + 6) !== 0) {
    throw new Error("Multi-disk .zip archives are not supported.");
  }
  const count = u16(view, eocd + 10);
  const directorySize = u32(view, eocd + 12);
  const directoryOffset = u32(view, eocd + 16);
  if (count === 0xffff || directorySize === U32_MAX || directoryOffset === U32_MAX) {
    throw new Error("ZIP64 archives are not supported. Unzip it and import archive.json instead.");
  }
  ensureRange(bytes, directoryOffset, directorySize);

  const decoder = new TextDecoder("utf-8");
  const entries: ZipDirectoryEntry[] = [];
  let cursor = directoryOffset;
  const end = directoryOffset + directorySize;
  for (let index = 0; index < count; index += 1) {
    ensureRange(bytes, cursor, 46);
    if (u32(view, cursor) !== CENTRAL_HEADER_SIG) throw new Error(ZIP_INVALID_MESSAGE);
    const flags = u16(view, cursor + 8);
    const method = u16(view, cursor + 10);
    const crc = u32(view, cursor + 16);
    const compressedSize = u32(view, cursor + 20);
    const size = u32(view, cursor + 24);
    const nameLength = u16(view, cursor + 28);
    const extraLength = u16(view, cursor + 30);
    const commentLength = u16(view, cursor + 32);
    const localOffset = u32(view, cursor + 42);
    ensureRange(bytes, cursor + 46, nameLength);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    entries.push({ name, method, flags, crc, compressedSize, size, localOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
    if (cursor > end) throw new Error(ZIP_INVALID_MESSAGE);
  }
  return entries;
}

/**
 * Inflate one raw-DEFLATE payload. Uses only the DecompressionStream's own
 * reader/writer, so it works in pages and extension workers without buffering
 * through Response.
 */
async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  const decompressor = new DecompressionStream("deflate-raw");
  const writer = decompressor.writable.getWriter();
  const reader = decompressor.readable.getReader();
  let writeError: unknown;
  const writing = (async () => {
    await writer.write(compressed as unknown as BufferSource);
    await writer.close();
  })().catch((error: unknown) => {
    writeError = error;
  });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
  } catch (error) {
    await writing;
    throw error;
  }
  await writing;
  if (writeError) throw writeError;
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

/**
 * Extract one entry as UTF-8 text. STORE (what Aftersee writes) and DEFLATE
 * are supported; encrypted entries, other compression methods, ZIP64 and bad
 * checksums are rejected with a plain message instead of returning garbage.
 */
export async function readZipTextEntry(bytes: Uint8Array, name: string): Promise<string | null> {
  const entry = readZipDirectory(bytes).find((candidate) => candidate.name === name);
  if (!entry) return null;
  if (entry.flags & 0x0001) throw new Error("That .zip archive is password-protected. Remove the password and try again.");
  if (entry.method !== COMPRESSION_STORE && entry.method !== 8) {
    throw new Error("This .zip archive uses compression that Aftersee cannot read. Unzip it and import archive.json instead.");
  }
  ensureRange(bytes, entry.localOffset, 30);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (u32(view, entry.localOffset) !== LOCAL_HEADER_SIG) throw new Error(ZIP_INVALID_MESSAGE);
  const nameLength = u16(view, entry.localOffset + 26);
  const extraLength = u16(view, entry.localOffset + 28);
  const dataStart = entry.localOffset + 30 + nameLength + extraLength;
  ensureRange(bytes, dataStart, entry.compressedSize);
  const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);

  let data: Uint8Array;
  if (entry.method === COMPRESSION_STORE) {
    if (entry.compressedSize !== entry.size) throw new Error(ZIP_INVALID_MESSAGE);
    data = compressed;
  } else {
    if (typeof DecompressionStream !== "function") {
      throw new Error("This .zip archive is compressed and cannot be read in this browser. Unzip it and import archive.json instead.");
    }
    try {
      data = await inflateRaw(compressed);
    } catch {
      throw new Error("This .zip archive could not be decompressed. Unzip it and import archive.json instead.");
    }
    if (data.length !== entry.size) throw new Error(ZIP_INVALID_MESSAGE);
  }
  if (crc32(data) !== entry.crc) {
    throw new Error("This .zip archive is damaged (checksum mismatch). Unzip it and import archive.json instead.");
  }
  return new TextDecoder("utf-8").decode(data);
}
