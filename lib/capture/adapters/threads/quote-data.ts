import { makeQuoted, safeHttpUrl } from "../../adapter";
import type { Author } from "../../../types";
import type { ThreadsQuote } from "./quote";

type ThreadsJson = Record<string, unknown>;

function asJsonRecord(value: unknown): ThreadsJson | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as ThreadsJson) : null;
}

/**
 * Threads ships its posts as Relay state inside plain
 * `<script type="application/json">` blobs (not JSON-LD). A quote whose DOM
 * preview only rendered its clamped header ("Quoted with a post") is still a
 * complete object there: `text_post_app_info.share_info.quoted_post`.
 */
function collectThreadsPosts(value: unknown, byCode: Map<string, ThreadsJson>, depth = 0): void {
  if (depth > 24) return;
  if (Array.isArray(value)) {
    for (const entry of value) collectThreadsPosts(entry, byCode, depth + 1);
    return;
  }
  const record = asJsonRecord(value);
  if (!record) return;
  const user = asJsonRecord(record.user);
  if (
    typeof record.code === "string" &&
    user &&
    typeof user.username === "string" &&
    asJsonRecord(record.text_post_app_info)
  ) {
    if (!byCode.has(record.code)) byCode.set(record.code, record);
  }
  for (const entry of Object.values(record)) collectThreadsPosts(entry, byCode, depth + 1);
}

interface ThreadsPageData {
  key: string;
  byCode: Map<string, ThreadsJson>;
}

let threadsPageDataCache: ThreadsPageData | null = null;

/** Parse the page's JSON blobs once per rendered state (SPA navigations change the key). */
function threadsPageData(doc: Document): ThreadsPageData | null {
  const scripts = Array.from(doc.querySelectorAll<HTMLScriptElement>('script[type="application/json"]')).filter(
    (script) => (script.textContent ?? "").length >= 1000,
  );
  if (scripts.length === 0) return null;
  const key = scripts
    .map((script) => {
      const text = script.textContent ?? "";
      return `${text.length}:${text.slice(0, 48)}`;
    })
    .join("|");
  if (threadsPageDataCache?.key === key) return threadsPageDataCache;
  const byCode = new Map<string, ThreadsJson>();
  for (const script of scripts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(script.textContent ?? "");
    } catch {
      continue;
    }
    collectThreadsPosts(parsed, byCode);
  }
  threadsPageDataCache = { key, byCode };
  return threadsPageDataCache;
}

function quotedJsonText(quoted: ThreadsJson): string {
  const caption = asJsonRecord(quoted.caption);
  if (typeof caption?.text === "string" && caption.text.trim()) return caption.text;
  const info = asJsonRecord(quoted.text_post_app_info);
  const fragments = asJsonRecord(info?.text_fragments)?.fragments;
  if (!Array.isArray(fragments)) return "";
  return fragments
    .map((fragment) => {
      const piece = asJsonRecord(fragment);
      return typeof piece?.plaintext === "string" ? piece.plaintext : "";
    })
    .filter(Boolean)
    .join("");
}

/** Complete the quoted author/text/url from page data when the preview did not render a quote card. */
function embeddedQuotedFrom(element: HTMLElement, ownExternalId?: string): ThreadsQuote | null {
  if (!ownExternalId) return null;
  const data = threadsPageData(element.ownerDocument);
  if (!data) return null;
  const outer = data.byCode.get(ownExternalId);
  if (!outer) return null;
  const info = asJsonRecord(outer.text_post_app_info);
  const quoted = asJsonRecord(asJsonRecord(info?.share_info)?.quoted_post);
  if (!quoted) return null;
  const externalId = typeof quoted.code === "string" ? quoted.code : undefined;
  const user = asJsonRecord(quoted.user);
  const username = typeof user?.username === "string" ? user.username.replace(/^@/, "") : undefined;
  if (!externalId || !username) return null;
  const name = (typeof user?.full_name === "string" && user.full_name.trim()) || username;
  const url =
    (typeof quoted.permalink === "string" ? safeHttpUrl(quoted.permalink) : undefined) ??
    `https://www.threads.com/@${encodeURIComponent(username)}/post/${externalId}`;
  const author: Author = {
    name,
    handle: username,
    url: `https://www.threads.com/@${username}`,
    ...(typeof user?.profile_pic_url === "string" ? { avatar: user.profile_pic_url } : {}),
    ...(user?.is_verified === true ? { verified: true } : {}),
  };
  const takenAt = typeof quoted.taken_at === "number" ? quoted.taken_at * 1000 : null;
  const ref = makeQuoted({
    platform: "threads",
    externalId,
    url,
    author,
    text: quotedJsonText(quoted),
    media: [],
    postedAt: takenAt,
    postedLabel: null,
  });
  return { node: null, ref, media: [], text: ref.text };
}

export { asJsonRecord, collectThreadsPosts, threadsPageData, quotedJsonText, embeddedQuotedFrom };
export type { ThreadsJson, ThreadsPageData };
