import { buildDraft, sourceContext } from "../../../adapter";
import { normalizeWhitespace } from "../../../../text";
import type { Author, PostDraft } from "../../../../types";
import { hnCount } from "../stats";
import { declaredLang, renderedText } from "../text";
import { parseHackerNewsDate } from "../time";

/**
 * Contract row `hackernews.user` — https://news.ycombinator.com/user?id=<name>.
 *
 * HN has no posts on a profile: the page is one small table with the account
 * facts as `<tr><td>user:</td><td>name</td></tr>` rows (user, created, karma,
 * about). The row's own value cell is the value; nothing is read from a
 * locale-dependent label other than HN's fixed field names. Karma is the
 * account's positive-response total, so it lands in `stats.reactions`, and
 * `created` is kept as the posted label/date of this profile record.
 */

type ProfileField = "user" | "created" | "karma" | "about";

const PROFILE_FIELD = /^(user|created|karma|about)\s*:$/i;

function profileLabel(cell: Element): ProfileField | null {
  const text = normalizeWhitespace(cell.textContent ?? "");
  const match = PROFILE_FIELD.exec(text);
  return match ? (match[1]!.toLowerCase() as ProfileField) : null;
}

function isProfileTable(table: HTMLElement): boolean {
  for (const row of Array.from(table.querySelectorAll<HTMLTableRowElement>("tr"))) {
    if (row.closest("table") !== table) continue;
    const first = row.cells[0];
    if (first && profileLabel(first)) return true;
  }
  return false;
}

function tablesIn(root: ParentNode): HTMLElement[] {
  const tables = Array.from(root.querySelectorAll<HTMLElement>("table"));
  if (root instanceof HTMLElement && root.tagName === "TABLE") tables.unshift(root);
  return tables;
}

/** The innermost table carrying the profile field rows (never the page wrapper). */
function profileTableIn(root: ParentNode): HTMLElement | null {
  const candidates = tablesIn(root).filter(isProfileTable);
  if (candidates.length === 0) return null;
  return candidates.find((table) => !candidates.some((other) => other !== table && table.contains(other))) ?? null;
}

/** The one profile-table item the `hackernews.user` page exposes. */
export function findHackerNewsProfile(root: ParentNode): HTMLElement[] {
  const table = profileTableIn(root);
  return table ? [table] : [];
}

export function isHackerNewsProfile(element: Element): boolean {
  const table = profileTableIn(element.ownerDocument);
  return table !== null && table === element;
}

function profileHandleFromHref(href: string): string | undefined {
  try {
    const url = new URL(href);
    if (url.pathname !== "/user" && url.pathname !== "/user/") return undefined;
    return url.searchParams.get("id")?.trim() || undefined;
  } catch {
    return undefined;
  }
}

interface ProfileFields {
  user?: string;
  created?: string;
  karma?: string;
  about?: string;
  /** Exact account-creation time: the user row's `timestamp` attribute (Unix seconds). */
  createdAtMs?: number;
}

function readProfileFields(table: HTMLElement): ProfileFields {
  const fields: ProfileFields = {};
  for (const row of Array.from(table.querySelectorAll<HTMLTableRowElement>("tr"))) {
    if (row.closest("table") !== table) continue;
    const cells = Array.from(row.cells);
    if (cells.length < 2) continue;
    const label = profileLabel(cells[0]!);
    if (!label) continue;
    const value = cells[1]!;
    if (label === "about") fields.about = renderedText(value).trim();
    else fields[label] = normalizeWhitespace(value.textContent ?? "");
    if (label === "user") {
      const stamp = value.getAttribute("timestamp")?.trim() ?? "";
      if (/^\d+$/.test(stamp)) {
        const n = Number(stamp);
        // HN writes seconds; tolerate a millisecond value if the attribute ever changes.
        fields.createdAtMs = n < 1e12 ? n * 1000 : n;
      }
    }
  }
  return fields;
}

export function extractHackerNewsUser(element: HTMLElement): PostDraft | null {
  if (!isHackerNewsProfile(element)) return null;
  const fields = readProfileFields(element);
  const username = normalizeWhitespace(fields.user ?? "") || profileHandleFromHref(location.href);
  if (!username) return null;

  const profileUrl = `https://news.ycombinator.com/user?id=${encodeURIComponent(username)}`;
  const author: Author = { name: username, handle: username, id: username, url: profileUrl };
  const about = fields.about?.trim() ?? "";
  const created = normalizeWhitespace(fields.created ?? "") || null;
  const karma = hnCount(fields.karma);
  // With no bio the profile still has to give the archive something readable.
  const summary = [
    `Hacker News profile: ${username}`,
    created ? `Created: ${created}` : "",
    karma !== undefined ? `Karma: ${karma}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return buildDraft({
    platform: "hackernews",
    element,
    // The username is HN's own account id; the prefix keeps it apart from the
    // numeric story ids in the same platform namespace.
    permalink: {
      externalId: `user:${username}`,
      canonicalUrl: profileUrl,
      observedUrl: profileUrl,
      kind: "post",
    },
    author,
    text: about || summary,
    media: [],
    context: sourceContext("profile", "Hacker News", profileUrl),
    postedLabel: created,
    // The user row carries the exact creation time; "created:" is only a day.
    postedAt: fields.createdAtMs ?? (created ? parseHackerNewsDate(created) : null),
    stats: karma !== undefined ? { reactions: karma } : undefined,
    lang: declaredLang(element),
  });
}
