import type { Author } from "./types";

/** Stable key for the People facet; handles beat display names when present. */
export function normalizeAuthorKey(author: Pick<Author, "name" | "handle">): string {
  const raw = (author.handle || author.name || "unknown")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return raw.slice(0, 200) || "unknown";
}

export function authorInitials(name: string): string {
  const clean = name.trim();
  if (!clean) return "?";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return Array.from(parts[0]!)[0] ?? "?";
  return `${Array.from(parts[0]!)[0] ?? ""}${Array.from(parts[parts.length - 1]!)[0] ?? ""}`.toUpperCase();
}
