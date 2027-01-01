import { safeHttpUrl } from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";

function itemPermalink(row: HTMLElement): Permalink | null {
  const id = row.id || row.querySelector<HTMLElement>("[data-id]")?.dataset.id;
  if (!id || !/^\d+$/.test(id)) return null;
  return parsePermalink(`https://news.ycombinator.com/item?id=${id}`, "hackernews");
}

function storyAnchor(row: HTMLElement): HTMLAnchorElement | null {
  return row.querySelector<HTMLAnchorElement>("span.titleline > a, td.title a");
}

/**
 * True when an href points at Hacker News' own item page: the relative
 * "item?id=…" HN writes, or its absolute form. An outbound link that merely
 * happens to use the path "/item?id=…" on another host is not a self link.
 */
function isItemHref(href: string): boolean {
  if (/^\/?item\?id=/.test(href)) return true;
  try {
    const url = new URL(href);
    return /(^|\.)news\.ycombinator\.com$/.test(url.hostname) && url.pathname === "/item";
  } catch {
    return false;
  }
}

/** The story's own permalink is item?id=…; anything else is the outbound link. */
function outboundOf(row: HTMLElement): string | undefined {
  const href = storyAnchor(row)?.getAttribute("href") ?? "";
  if (!href || isItemHref(href)) return undefined;
  return safeHttpUrl(href) ?? undefined;
}

/**
 * The story's own item-link(s), excluding the age link: the comment count
 * ("211 comments") and, for a story with none yet, the bare "discuss" action
 * are both this same `item?id=…` anchor. Reading that relationship avoids
 * depending on the English words next to the number.
 */
function itemLinksOf(meta: HTMLElement): HTMLAnchorElement[] {
  return Array.from(meta.querySelectorAll<HTMLAnchorElement>('a[href*="item?id="]')).filter(
    (anchor) => !anchor.closest("span.age, a.age") && isItemHref(anchor.getAttribute("href") ?? ""),
  );
}

export { isItemHref, itemLinksOf, itemPermalink, outboundOf, storyAnchor };
