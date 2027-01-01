import { normalizeWhitespace } from "../../../text";

/**
 * Weibo hashtags are real links to the site's topic search. The visible text
 * is often localised, but the href is structural: `s.weibo.com/weibo?q=`
 * followed by a query that is wrapped in `#…#`. Read the topic from the
 * anchor label (after removing icon-font glyphs) and use the query only to
 * confirm that the link is a hashtag, never to classify UI copy.
 */
const TOPIC_HOSTS = new Set(["s.weibo.com", "s.weibo.cn", "search.weibo.com"]);
const PRIVATE_USE = /[\uE000-\uF8FF]/g;
const MAX_TOPICS = 20;

function anchorLabel(anchor: HTMLAnchorElement): string {
  const clone = anchor.cloneNode(true) as HTMLAnchorElement;
  // The super-topic anchor wraps its icon in `<i class="wbicon">`; Chrome's
  // innerText adds a private-use glyph for it. Strip both so the label is
  // just the visible topic text.
  for (const icon of Array.from(clone.querySelectorAll(".wbicon"))) icon.remove();
  return normalizeWhitespace(clone.textContent ?? "").replace(PRIVATE_USE, "").trim();
}

function topicsOf(element: HTMLElement, ignore: HTMLElement | null): string[] | undefined {
  const topics: string[] = [];
  const seen = new Set<string>();

  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (ignore?.contains(anchor)) continue;
    const href = anchor.getAttribute("href") ?? "";
    if (!href) continue;

    let url: URL;
    try {
      url = new URL(href, "https://weibo.com");
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    // `/weibo?q=…` and `/weibo/<encoded query>` are both topic search URLs.
    if (!TOPIC_HOSTS.has(host) || !/^\/weibo(?:\/|$)/.test(url.pathname)) continue;

    let q = (url.searchParams.get("q") ?? "").trim();
    if (!q) {
      // Some search cards link the hashtag as a path segment instead of ?q=:
      // `https://s.weibo.com/weibo/%23example%23`.
      const prefix = "/weibo/";
      if (url.pathname.startsWith(prefix)) {
        try {
          q = decodeURIComponent(url.pathname.slice(prefix.length)).replace(/\/+$/, "").trim();
        } catch {
          continue;
        }
      }
    }
    // The query has to be a hashtag query: `#topic#`.
    if (q.length < 3 || !q.startsWith("#") || !q.endsWith("#")) continue;

    let label = anchorLabel(anchor);
    if (label.startsWith("#") && label.endsWith("#")) label = label.slice(1, -1);
    // Some anchors only show an icon; keep the information from the query.
    if (!label) label = q.slice(1, -1);
    label = normalizeWhitespace(label).replace(/^#+/, "").replace(/#+$/, "").trim();
    if (!label) continue;

    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    topics.push(label);
    if (topics.length >= MAX_TOPICS) break;
  }

  return topics.length > 0 ? topics : undefined;
}

export { topicsOf };
