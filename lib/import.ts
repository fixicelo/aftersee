/**
 * File-preparation helpers for the archive importer.
 *
 * The actual restore logic lives in `entrypoints/options/Options.tsx` and
 * `lib/db.ts`; this module turns a picked file into the archive JSON text they
 * expect. Plain `.json` / `.skbk` files pass through, Aftersee's own
 * "Everything" `.zip` is read directly (its `archive.json` entry), and
 * Markdown exports get a clear view-only message instead of "not valid JSON".
 */

import { looksLikeMarkdownExport, MARKDOWN_IMPORT_MESSAGE } from "./export";
import { isZipBytes, readZipDirectory, readZipTextEntry } from "./zip";

export { MARKDOWN_IMPORT_MESSAGE };

export const ZIP_IMPORT_NO_ARCHIVE_MESSAGE =
  "That .zip archive does not contain archive.json. Choose a Aftersee Everything archive, or unzip it and import archive.json.";

/**
 * Decode a picked file into archive JSON text.
 *
 * - `.md` / `.markdown`: rejected up front as view-only, even if empty.
 * - ZIP local header / empty-archive EOCD (magic bytes, not the extension):
 *   `archive.json` at the root (or inside a single top-level folder) is read
 *   out. Store and deflate entries are supported by `lib/zip.ts`; anything
 *   else throws a plain, specific message.
 * - everything else: UTF-8 text for `parseArchiveFile`. A mislabelled
 *   Markdown export is caught here too, so callers get the same view-only
 *   message whatever the file extension says.
 *
 * Encrypted `.skbk` backups are handled before this is called: callers must
 * check `isEncryptedBackup(bytes)` and decrypt first.
 */
export async function prepareImport(fileName: string, bytes: Uint8Array): Promise<string> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    throw new Error(MARKDOWN_IMPORT_MESSAGE);
  }

  if (isZipBytes(bytes)) {
    const entries = readZipDirectory(bytes);
    const entry =
      entries.find((candidate) => candidate.name === "archive.json") ??
      entries.find((candidate) => /(^|\/)archive\.json$/i.test(candidate.name));
    if (!entry) throw new Error(ZIP_IMPORT_NO_ARCHIVE_MESSAGE);
    const archive = await readZipTextEntry(bytes, entry.name);
    if (archive === null) throw new Error(ZIP_IMPORT_NO_ARCHIVE_MESSAGE);
    return archive;
  }

  const text = new TextDecoder("utf-8").decode(bytes);
  if (looksLikeMarkdownExport(text)) throw new Error(MARKDOWN_IMPORT_MESSAGE);
  return text;
}
