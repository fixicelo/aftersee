import type { MediaRef, Platform, PostDraft } from "../types";

/**
 * Save the page you are looking at, on any site.
 *
 * This function is injected into the page with `chrome.scripting.executeScript`,
 * so it must be completely self-contained: no imports, no closures, no helper
 * functions from this bundle. It is also the fallback capture path for X,
 * 小紅書, Reddit and ordinary articles where a host-specific feed adapter would
 * be brittle or unavailable.
 *
 * `doc` and `href` are injectable so the same logic can run against a
 * supplied document without a live browser.
 */
export function extractPageDraft(doc: Document = document, href: string = location.href): PostDraft | null {
  const TRACKING = /^(utm_|fbclid|gclid|igshid|igsh$|mibextid|ref$|ref_src$|ref_url$|share_id$|slsource$)/i;

  const clean = (value: string): string =>
    value
      .replace(/[\u200B-\u200D\uFEFF\u2060]/g, "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

  const safeUrl = (raw: string | null | undefined, base: string, keepHash = false): string | null => {
    if (!raw) return null;
    try {
      const url = new URL(raw, base);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      if (!keepHash) url.hash = "";
      // This function is serialized into the page, so it cannot import the
      // URL helper. Firefox content scripts also need forEach here: spreading
      // searchParams.keys() throws through Xray vision.
      const keys: string[] = [];
      url.searchParams.forEach((_value, key) => keys.push(key));
      for (const key of keys) {
        if (TRACKING.test(key)) url.searchParams.delete(key);
      }
      return url.toString();
    } catch {
      return null;
    }
  };

  const hash = (value: string): string => {
    let h = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      h ^= value.charCodeAt(index);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  };

  const meta = (name: string): string => {
    const node =
      doc.querySelector(`meta[property="${name}"]`) ??
      doc.querySelector(`meta[name="${name}"]`) ??
      doc.querySelector(`meta[itemprop="${name}"]`);
    return clean(node?.getAttribute("content") ?? "");
  };

  const host = (() => {
    try {
      return new URL(href).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();

  const platform: Platform = /(^|\.)facebook\.com$/.test(host)
    ? "facebook"
    : /(^|\.)instagram\.com$/.test(host)
      ? "instagram"
      : /(^|\.)threads\.(com|net)$/.test(host)
        ? "threads"
        : /(^|\.)(x|twitter)\.com$/.test(host)
          ? "x"
          : /(^|\.)(xiaohongshu|xhslink|rednote)\.com$/.test(host)
            ? "xiaohongshu"
            : /(^|\.)reddit\.com$/.test(host) || /(^|\.)redd\.it$/.test(host)
              ? "reddit"
              : "web";

  // ---- JSON-LD -----------------------------------------------------------
  type Ld = Record<string, unknown>;
  const ldNodes: Ld[] = [];
  for (const script of Array.from(doc.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]'))) {
    try {
      const parsed: unknown = JSON.parse(script.textContent ?? "");
      const queue: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
      while (queue.length > 0) {
        const node = queue.shift();
        if (!node || typeof node !== "object") continue;
        const record = node as Ld;
        ldNodes.push(record);
        if (Array.isArray(record["@graph"])) queue.push(...(record["@graph"] as unknown[]));
      }
    } catch {
      // A malformed block must not lose the whole page.
    }
  }

  const ld = ldNodes.find((node) => {
    const type = node["@type"];
    const types = Array.isArray(type) ? type.map(String) : [String(type ?? "")];
    return types.some((entry) =>
      /Article|BlogPosting|NewsArticle|SocialMediaPosting|DiscussionForumPosting|WebPage/i.test(entry),
    );
  });

  const ldValue = (key: string): unknown => ld?.[key];

  const ldText = (key: string): string => {
    const value = ldValue(key);
    if (typeof value === "string") return clean(value);
    if (value && typeof value === "object" && !Array.isArray(value) && "name" in value) {
      const name = (value as Ld).name;
      return typeof name === "string" ? clean(name) : "";
    }
    return "";
  };

  const ldAuthorName = (): string => {
    const value = ldValue("author");
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string") return clean(first);
    if (first && typeof first === "object") {
      const record = first as Ld;
      if (typeof record.name === "string") {
        const value = clean(record.name);
        if (value) return value;
      }
    }
    return "";
  };

  const title = meta("og:title") || clean(doc.title);
  const description = meta("og:description") || meta("twitter:description") || meta("description");

  // ---- canonical URL and identity ---------------------------------------
  const canonicalHref = doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
  // Hash routes (example.com/#/post/1) are distinct pages when the site gives
  // us no canonical link; keep the fragment for identity in that case.
  let canonical =
    safeUrl(canonicalHref, href) ?? safeUrl(href, href, !canonicalHref) ?? href;
  try {
    const parsed = new URL(canonical);
    const current = new URL(href);
    // Some sites point every article at the homepage; prefer the real path.
    if (parsed.pathname === "/" && current.pathname !== "/") {
      canonical = safeUrl(href, href, !canonicalHref) ?? current.toString();
    }
  } catch {
    // Keep the string we have.
  }

  let externalId = "";
  if (platform === "x") externalId = canonical.match(/\/status\/(\d+)/)?.[1] ?? "";
  else if (platform === "reddit") externalId = canonical.match(/\/comments\/([a-z0-9]+)/i)?.[1] ?? "";
  else if (platform === "instagram") {
    externalId = canonical.match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? "";
  } else if (platform === "threads") {
    externalId = canonical.match(/\/post\/([A-Za-z0-9_-]+)/)?.[1] ?? canonical.match(/\/t\/([A-Za-z0-9_-]+)/)?.[1] ?? "";
  } else if (platform === "facebook") {
    const url = new URL(canonical);
    const query = url.searchParams;
    const path = url.pathname;
    const share = path.match(/\/share\/(p|v|r)\/([^/]+)/);
    externalId =
      query.get("story_fbid") ??
      query.get("fbid") ??
      query.get("v") ??
      path.match(/\/groups\/[^/]+\/posts\/([^/]+)/)?.[1] ??
      path.match(/\/permalink\/(\d+)/)?.[1] ??
      path.match(/\/posts\/(\d+)/)?.[1] ??
      path.match(/\/videos\/(\d+)/)?.[1] ??
      path.match(/\/reel\/(\d+)/)?.[1] ??
      (share ? `share-${share[1]}-${share[2]}` : "");
  } else if (platform === "xiaohongshu") {
    externalId = canonical.match(/\/(?:explore|discovery\/item)\/([A-Za-z0-9]+)/)?.[1] ?? "";
  }
  if (!externalId) externalId = `page-${hash(canonical)}`;

  // ---- author -----------------------------------------------------------
  const handleFromUrl =
    platform === "x"
      ? canonical.match(/^\w+:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/]+)\/status\//)?.[1]
      : platform === "reddit"
        ? canonical.match(/\/user\/([^/]+)/)?.[1]
        : platform === "threads"
          ? canonical.match(/^https?:\/\/[^/]+\/@([^/]+)\/post\//)?.[1]
          : platform === "instagram"
            ? canonical.match(/^https?:\/\/[^/]+\/([^/]+)\/(?:p|reel|tv)\//)?.[1]
            : undefined;

  // Social pages put the author in the title: "Ming (@<handle>) on X: …".
  const socialTitle = title.match(/^(.+?)\s*(?:\(@([^)]+)\))?\s+on\s+(?:X|Twitter|Threads|Instagram)(?::|$)/);
  const titleAuthor = clean(socialTitle?.[1] ?? "");

  // `article:author` is frequently a profile URL, not a display name.
  const articleAuthor = clean(meta("article:author"));
  const articleAuthorUrl = /^https?:\/\//i.test(articleAuthor) ? safeUrl(articleAuthor, canonical) : null;
  const articleAuthorHandle = articleAuthorUrl?.match(/\/(?:@)?([A-Za-z0-9_.]+)\/?$/)?.[1];

  const authorName =
    ldAuthorName() ||
    (articleAuthor && !/^https?:\/\//i.test(articleAuthor) ? articleAuthor : "") ||
    clean(meta("author")) ||
    clean(doc.querySelector<HTMLElement>('[rel="author"]')?.textContent ?? "") ||
    clean(doc.querySelector<HTMLElement>('[itemprop="author"] [itemprop="name"]')?.textContent ?? "") ||
    clean(doc.querySelector<HTMLElement>("shreddit-post")?.getAttribute("author") ?? "") ||
    titleAuthor ||
    clean(meta("og:site_name")) ||
    host ||
    "Unknown";

  const handle =
    handleFromUrl ||
    clean(doc.querySelector<HTMLElement>("shreddit-post")?.getAttribute("author") ?? "").replace(/^u\//, "") ||
    socialTitle?.[2] ||
    articleAuthorHandle ||
    title.match(/\(@([A-Za-z0-9_.]+)\)/)?.[1] ||
    (platform === "xiaohongshu" ? clean(meta("og:title")).match(/@([^\s]+)/)?.[1] : undefined);

  const authorUrl =
    platform === "x" && handle
      ? `https://x.com/${handle}`
      : platform === "reddit" && handle
        ? `https://www.reddit.com/user/${handle}`
        : articleAuthorUrl ??
          safeUrl(doc.querySelector<HTMLAnchorElement>('[rel="author"]')?.href, canonical) ??
          undefined;

  // ---- body text --------------------------------------------------------
  const NOISE =
    /^(advertisement|advertising|sponsored|share|tweet|print|email|copy link|subscribe|sign in|log in|menu|home|cookie(s)?|accept all|reject all|skip to content|read more|learn more|follow us|newsletter|comments?|related|more from|you may also like|上一頁|下一頁|返回|分享|收藏|讚好|留言|登入|註冊|廣告|更多|查看全部)$/i;

  const bodyText = (): string => {
    const roots = [
      doc.querySelector("article"),
      doc.querySelector("main"),
      doc.querySelector('[role="main"]'),
      doc.querySelector("#content"),
      doc.body,
    ].filter((node): node is HTMLElement => !!node);

    let best = "";
    for (const root of roots) {
      const paragraphs = Array.from(root.querySelectorAll("p"))
        .map((node) => clean((node as HTMLElement).innerText || node.textContent || ""))
        .filter((text) => text.length >= 40 && !NOISE.test(text));
      const candidate = paragraphs.join("\n\n");
      if (candidate.length > best.length) best = candidate;
    }

    if (best.length < 80) {
      const root = doc.querySelector("article") ?? doc.body;
      const lines = clean((root as HTMLElement).innerText || root.textContent || "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length >= 20 && !NOISE.test(line));
      best = lines.join("\n");
    }
    return best.slice(0, 6000);
  };

  let text = clean(String(ldText("articleBody") || ""));
  const social = platform !== "web" && platform !== "reddit";
  if (text.length < 40) {
    if (description.length >= 30) text = description;
    else text = bodyText();
  }
  if (!social && title && text && !text.includes(title) && title.length > 4 && title.length < 200) {
    text = `${title}\n\n${text}`;
  }
  if (!text) text = social ? description || title : title;
  text = text.slice(0, 12_000);

  // ---- media ------------------------------------------------------------
  const media: MediaRef[] = [];
  const seen = new Set<string>();
  const addMedia = (raw: string | null | undefined, alt?: string) => {
    const url = safeUrl(raw, canonical);
    if (!url || media.length >= 8) return;
    let key: string;
    try {
      key = new URL(url).pathname;
    } catch {
      key = url;
    }
    if (seen.has(key)) return;
    seen.add(key);
    media.push({ url, kind: "image", alt: alt ? alt.slice(0, 300) : undefined });
  };

  addMedia(meta("og:image"), title);
  addMedia(meta("twitter:image"), title);
  const ldImage = ldValue("image");
  if (typeof ldImage === "string") addMedia(ldImage);
  else if (Array.isArray(ldImage)) {
    for (const entry of ldImage) {
      if (typeof entry === "string") addMedia(entry);
      else if (entry && typeof entry === "object" && "url" in entry) addMedia(String((entry as Ld).url));
    }
  } else if (ldImage && typeof ldImage === "object" && "url" in (ldImage as Ld)) {
    addMedia(String((ldImage as Ld).url));
  }

  for (const img of Array.from(doc.querySelectorAll<HTMLImageElement>("article img, main img"))) {
    if (media.length >= 8) break;
    const width = img.naturalWidth || Number(img.getAttribute("width") ?? 0);
    const height = img.naturalHeight || Number(img.getAttribute("height") ?? 0);
    if (width > 0 && width < 200) continue;
    if (height > 0 && height < 120) continue;
    const alt = img.getAttribute("alt") ?? "";
    if (/avatar|profile|icon|logo|emoji/i.test(alt)) continue;
    addMedia(img.currentSrc || img.getAttribute("src"), alt);
  }

  if (text.length < 12 && media.length === 0) return null;

  // ---- dates ------------------------------------------------------------
  const publishedRaw =
    meta("article:published_time") ||
    meta("datePublished") ||
    clean(String(ldText("datePublished") || "")) ||
    doc.querySelector<HTMLTimeElement>("time[datetime]")?.getAttribute("datetime") ||
    "";
  const published = publishedRaw ? Date.parse(publishedRaw) : Number.NaN;
  const postedAt = Number.isNaN(published) ? null : published;

  const ldType = String(ldValue("@type") ?? "");
  const isForum =
    platform === "reddit" ||
    /DiscussionForumPosting/i.test(ldType) ||
    /\/(forum|thread|discussion)\//i.test(canonical) ||
    (platform === "facebook" && /\/groups\//.test(canonical));

  const kind =
    platform === "xiaohongshu"
      ? "note"
      : /\/(?:reel|reels)\//.test(canonical)
        ? "reel"
        : /\/(?:watch|videos)\//.test(canonical) || /[?&]v=/.test(canonical)
          ? "video"
          : "post";

  const siteName = clean(meta("og:site_name")) || host || undefined;
  const subreddit = canonical.match(/\/r\/([^/]+)/)?.[1];

  return {
    platform,
    externalId: externalId.slice(0, 256),
    idQuality: "canonical",
    kind,
    url: canonical.slice(0, 4000),
    author: {
      name: authorName.slice(0, 200),
      handle: handle ? handle.replace(/^@/, "").slice(0, 200) : undefined,
      url: authorUrl ? authorUrl.slice(0, 2000) : undefined,
    },
    text,
    media,
    context: {
      surface: isForum ? "forum" : "post",
      sourceName: (subreddit ? `r/${subreddit}` : siteName)?.slice(0, 200),
      sourceUrl: canonical.slice(0, 2000),
      siteName: host || undefined,
    },
    postedAt,
    postedLabel: postedAt ? new Date(postedAt).toLocaleDateString() : null,
    capturedAt: Date.now(),
    isAd: false,
    isForum,
    hasMedia: media.length > 0,
    adSignals: [],
  };
}
