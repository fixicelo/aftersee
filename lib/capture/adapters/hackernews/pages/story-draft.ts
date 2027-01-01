import { buildDraft, pickAuthor, sourceContext } from "../../../adapter";
import { normalizeWhitespace, parseRelativeTime } from "../../../../text";
import type { PostDraft, Surface } from "../../../../types";
import { itemPermalink, outboundOf } from "../links";
import { pollOptionsFor } from "../poll";
import { looksLikeJobRow, storyTitle } from "../row";
import { statsOf } from "../stats";
import { storyText } from "../story";
import { subtypeOf } from "../subtype";
import { declaredLang } from "../text";
import { parseHackerNewsDate } from "../time";

/**
 * Shared story-row extraction behind both feed pages: `hackernews.home`
 * (front page, Ask list, /jobs) and `hackernews.item` (one submission's
 * thread). Only the generic Surface value differs between the two.
 */
export function extractHackerNewsStory(element: HTMLElement, surface: Surface): PostDraft | null {
  const title = storyTitle(element);
  if (!title) return null;
  const info = itemPermalink(element);
  if (!info) return null;

  // A story row's author/age live in the next table row.
  const meta = element.nextElementSibling;
  const picked = pickAuthor(meta instanceof HTMLElement ? meta : element, "hackernews", [
    "a.hnuser",
    'a[href^="user?id="]',
  ]);
  // On HN the account *is* the id; the profile route has no vanity name.
  const username = picked.id ?? (picked.handle && picked.handle !== "user" ? picked.handle : undefined);
  const author = username
    ? { ...picked, name: picked.name === "Unknown" ? username : picked.name, handle: username, id: username }
    : picked;
  const age = meta?.querySelector<HTMLAnchorElement>("span.age, a.age") ?? null;
  const label = normalizeWhitespace(age?.textContent ?? "") || null;
  const titled = age?.getAttribute("title");
  // HN writes "<ISO timestamp>" (UTC) without an offset; Date.parse
  // would read it as local time and shift every story by the viewer's UTC
  // offset (8 hours in the local timezone).
  // Prefer the absolute stamp in the title attribute; if HN ever omits or
  // breaks it, the relative label is still better than no timestamp.
  const at = (titled ? parseHackerNewsDate(titled) : null) ?? (label ? parseRelativeTime(label) : null);
  const metaElement = meta instanceof HTMLElement ? meta : null;
  // Link posts render the destination domain inside the title row's sitebit.
  const siteName = normalizeWhitespace(element.querySelector<HTMLElement>(".sitestr")?.textContent ?? "") || undefined;
  const context = sourceContext(surface, "Hacker News", location.href);

  return buildDraft({
    platform: "hackernews",
    element,
    permalink: info,
    author,
    text: storyText(element, title),
    media: [],
    context: siteName ? { ...context, siteName } : context,
    postedLabel: label,
    postedAt: at === null || Number.isNaN(at) ? null : at,
    stats: statsOf(metaElement),
    outboundUrl: outboundOf(element),
    subtype: subtypeOf(title, location.href, looksLikeJobRow(metaElement)),
    pollOptions: pollOptionsFor(element),
    lang: declaredLang(element),
  });
}
