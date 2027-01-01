/**
 * Encrypted backup file (roadmap 0.10).
 *
 * The archive is local-first, so the portability story cannot depend on a
 * server: one file the user can move between machines. That file is the only
 * place a passphrase is ever needed — plain export stays available and
 * unencrypted, because hiding that choice would be worse than offering it.
 *
 * Format (binary, little-endian by construction):
 *   0..5    magic "SKBK1"
 *   5       format version (1)
 *   6..22   PBKDF2 salt (16 bytes)
 *   22..34  AES-GCM IV (12 bytes)
 *   34..    ciphertext + 128-bit tag
 *
 * The header is passed as additional authenticated data, so a flipped version
 * byte or swapped salt fails decryption instead of silently changing the KDF.
 */

const MAGIC = new TextEncoder().encode("SKBK1");
const FORMAT_VERSION = 1;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const HEADER_BYTES = MAGIC.length + 1 + SALT_BYTES + IV_BYTES;
const PBKDF2_ITERATIONS = 310_000;
const MIN_PASSPHRASE = 8;

export const BACKUP_EXTENSION = "skbk";

function subtle(): SubtleCrypto {
  const crypto = globalThis.crypto;
  if (!crypto?.subtle) throw new Error("This browser cannot encrypt backups (WebCrypto unavailable).");
  return crypto.subtle;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await subtle().importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return subtle().deriveKey(
    {
      name: "PBKDF2",
      salt: salt as unknown as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function isEncryptedBackup(bytes: Uint8Array): boolean {
  if (bytes.length < HEADER_BYTES) return false;
  return MAGIC.every((byte, index) => bytes[index] === byte) && bytes[MAGIC.length] === FORMAT_VERSION;
}

/** Minimum policy; the UI can show strength, but the limit lives here. */
export function passphraseProblem(passphrase: string): string | null {
  if (passphrase.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters.`;
  if (/^\s+$/.test(passphrase)) return "Passphrase cannot be only spaces.";
  return null;
}

/** 0–4, for the strength meter. Length dominates; variety only nudges. */
export function passphraseStrength(passphrase: string): number {
  if (!passphrase) return 0;
  let score = 0;
  if (passphrase.length >= 8) score += 1;
  if (passphrase.length >= 12) score += 1;
  if (passphrase.length >= 16) score += 1;
  if (/[^a-zA-Z0-9]/.test(passphrase) || /[0-9]/.test(passphrase)) score += 1;
  return Math.min(4, score);
}

export async function encryptBackup(plaintext: string | Uint8Array, passphrase: string): Promise<Uint8Array> {
  const problem = passphraseProblem(passphrase);
  if (problem) throw new Error(problem);

  const data = typeof plaintext === "string" ? new TextEncoder().encode(plaintext) : plaintext;
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const header = new Uint8Array(HEADER_BYTES);
  header.set(MAGIC, 0);
  header[MAGIC.length] = FORMAT_VERSION;
  header.set(salt, MAGIC.length + 1);
  header.set(iv, MAGIC.length + 1 + SALT_BYTES);

  const key = await deriveKey(passphrase, salt);
  const ciphertext = new Uint8Array(
    await subtle().encrypt(
      { name: "AES-GCM", iv: iv as unknown as BufferSource, additionalData: header as unknown as BufferSource },
      key,
      data as unknown as BufferSource,
    ),
  );

  const out = new Uint8Array(header.length + ciphertext.length);
  out.set(header, 0);
  out.set(ciphertext, header.length);
  return out;
}

export async function decryptBackup(bytes: Uint8Array, passphrase: string): Promise<Uint8Array> {
  if (!isEncryptedBackup(bytes)) throw new Error("This is not a Aftersee encrypted backup.");
  const salt = bytes.slice(MAGIC.length + 1, MAGIC.length + 1 + SALT_BYTES);
  const iv = bytes.slice(MAGIC.length + 1 + SALT_BYTES, HEADER_BYTES);
  const header = bytes.slice(0, HEADER_BYTES);
  const ciphertext = bytes.slice(HEADER_BYTES);
  const key = await deriveKey(passphrase, salt);
  try {
    const plain = await subtle().decrypt(
      { name: "AES-GCM", iv: iv as unknown as BufferSource, additionalData: header as unknown as BufferSource },
      key,
      ciphertext as unknown as BufferSource,
    );
    return new Uint8Array(plain);
  } catch {
    throw new Error("Wrong passphrase, or the file was modified.");
  }
}

export async function decryptBackupToText(bytes: Uint8Array, passphrase: string): Promise<string> {
  return new TextDecoder().decode(await decryptBackup(bytes, passphrase));
}

/** Suggested download name; never includes the passphrase or the archive size. */
export function backupFileName(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 10);
  return `aftersee-backup-${stamp}.${BACKUP_EXTENSION}`;
}
