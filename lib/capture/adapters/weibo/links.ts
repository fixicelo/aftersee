import { parsePermalink, type Permalink } from "../../../canonical";
import { normalizeWhitespace } from "../../../text";
import type { WeiboQuote } from "./text";
import { bodyNodeOf } from "./text";
import { TIME_LABEL_HINT } from "./time";

const ITEM_SELECTOR = "article";
/**
 * Weibo hashes its class names; the repost block keeps a "quote" token. The
 * current-year desktop feed wraps the quoted status in `.retweet` or
 * `.wbpro-feed-reText` (neither matches the old quote-token selector), so the
 * quoted text and image were read as part of the outer post.
 */
const QUOTE_SELECTOR =
  '[class*="_quote"], [class*="quote_"], .wbpro-quote, blockquote, .retweet, [class*="wbpro-feed-reText"]';

/** True for a node inside a quoted block nested under the card being read. */
function inNestedQuote(node: Element, element: HTMLElement): boolean {
  const owner = node.closest(QUOTE_SELECTOR);
  return Boolean(owner && owner !== element && element.contains(owner));
}

/**
 * `video.weibo.com/show?fid=…` and `weibo.com/tv/show/…` are single-video
 * player pages. Their DOM has no status card: the only links around the
 * player are the fullscreen/playback chrome and the recommended-video rail.
 * The old fallback climbed from those links and stored the player shell as a
 * post ("Unknown", "按【Esc】退出网页全屏模式", a 4-image poster). Detect the
 * route so the fallback only applies to real feeds.
 */
function isWeiboVideoPage(href: string): boolean {
  try {
    const url = new URL(href);
    if (url.hostname.replace(/^www\./, "") === "video.weibo.com") return true;
    return /^\/tv\/show\//.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * The `/tv/show/<fid>` detail page has no <article>: the caption, author and
 * metrics live in a hashed `Detail_wrap` container next to the player. The
 * class-name prefix is the same one Weibo's CSS module keeps across builds
 * (`Detail_wrap_IZQWz` in the <YYYY-MM-DD> capture). Keep this narrower than
 * `isWeiboVideoPage`: `video.weibo.com/show?fid=…` was not probed and stays on
 * the old no-card path.
 */
function isWeiboVideoDetailPage(href: string): boolean {
  try {
    return /^\/tv\/show\/[^/]+\/?$/.test(new URL(href).pathname);
  } catch {
    return false;
  }
}

const TV_DETAIL_SELECTOR = '[class*="Detail_wrap"]';

/**
 * A status detail page (`/<uid>/<mid>`, `/detail/<mid>`, `/status/<mid>`)
 * carries exactly one status. Its <article> is the only real card: running
 * the feed permalink fallback there would climb from the lone permalink anchor
 * all the way to the page shell (#app), which also encloses the video modal /
 * mini-player. Tracking that shell turns the player UI text ("Video Player is
 * loading…", the caption-settings dialog) into a phantom post. While the
 * detail article is mounting (or being re-rendered to insert the player), the
 * correct answer is "no cards yet", never the page wrapper.
 */
function isWeiboDetailPage(href: string): boolean {
  try {
    const pathname = new URL(href).pathname;
    return (
      /^\/(?:u\/)?\d+\/[A-Za-z0-9]+\/?$/.test(pathname) ||
      /^\/(?:detail|status)\/[A-Za-z0-9]+\/?$/.test(pathname)
    );
  } catch {
    return false;
  }
}

function outermost(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(ITEM_SELECTOR));
}

function hasStatusLink(element: HTMLElement): boolean {
  return Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]")).some((anchor) =>
    Boolean(parsePermalink(anchor.href, "weibo")),
  );
}

interface WeiboLink {
  anchor: HTMLAnchorElement;
  info: Permalink;
}

/**
 * Links that can identify the card itself. Nested status cards (quotes,
 * comments, recommendations inside an article) never own the outer card's
 * permalink.
 */
function weiboLinkCandidates(element: HTMLElement): WeiboLink[] {
  const links: WeiboLink[] = [];
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const owner = anchor.closest('[role="article"], article');
    if (owner && owner !== element && element.contains(owner)) continue;
    const quote = anchor.closest(QUOTE_SELECTOR);
    if (quote && quote !== element && element.contains(quote)) continue;
    const info = parsePermalink(anchor.href, "weibo");
    if (!info) continue;
    links.push({ anchor, info });
  }
  return links;
}

/** The uid segment of a `/<uid>/<mid>` status link, when the link has one. */
function statusUidOf(anchor: HTMLAnchorElement): string | undefined {
  try {
    return new URL(anchor.href).pathname.match(/^\/(?:u\/)?(\d+)\/[A-Za-z0-9]+$/)?.[1];
  } catch {
    return undefined;
  }
}

/**
 * One post often exposes several links in the same card:
 *   - the status permalink (`/<uid>/<mid>`, `/detail/<mid>`, `/status/<mid>`)
 *   - the video player (`/tv/show/<fid>`, `video.weibo.com/show?fid=<fid>`)
 *   - tracking/share variants of the same status
 * The old picker scored every `post`/`video` link the same, so a repost card
 * could be stored once as `weibo:1034:<fid>` and once as `weibo:<mid>`.
 * Always prefer the status link (author's own uid and timestamp anchors
 * first); the fid is only the identity for video cards with no status link,
 * and then it is normalised to `https://weibo.com/tv/show/<fid>` with no
 * query string.
 */
function chooseWeiboLink(
  element: HTMLElement,
  authorHandle?: string,
): { anchor: HTMLAnchorElement; info: Permalink; hasVideoLink: boolean } | null {
  const candidates = weiboLinkCandidates(element);
  if (candidates.length === 0) return null;
  let best: { link: WeiboLink; score: number } | null = null;
  for (const link of candidates) {
    const info = link.info;
    const isVideo = info.kind === "video";
    let score = isVideo ? 10 : 100;
    if (!isVideo) {
      const uid = statusUidOf(link.anchor);
      if (uid && authorHandle && uid === authorHandle) score += 30;
      const className = typeof link.anchor.className === "string" ? link.anchor.className : "";
      if (/time/i.test(className) || link.anchor.closest('[class*="_time_"]')) score += 15;
      const label = normalizeWhitespace(link.anchor.textContent ?? "");
      if (!label || TIME_LABEL_HINT.test(label)) score += 5;
    }
    // Document order breaks ties: the timestamp/status anchor comes before the
    // video player controls in Weibo's card template.
    if (!best || score > best.score) best = { link, score };
  }
  const chosen = best!.link;
  const hasVideoLink = chosen.info.kind === "video" || candidates.some((link) => link.info.kind === "video");
  if (chosen.info.kind !== "video") {
    const mid = chosen.info.externalId;
    const uid = statusUidOf(chosen.anchor) ?? authorHandle;
    const canonicalUrl = uid ? `https://weibo.com/${uid}/${mid}` : `https://weibo.com/detail/${mid}`;
    // `observedUrl` keeps the feed's own query string (the existing adapter
    // contract reopens the exact post and tests pin `refer_flag`); the
    // tracking-free canonical URL is what `shareUrl` and the identity use.
    return {
      anchor: chosen.anchor,
      info: {
        externalId: mid,
        canonicalUrl,
        observedUrl: chosen.anchor.href,
        kind: "post",
      },
      hasVideoLink,
    };
  }
  const fid = chosen.info.externalId;
  const canonicalUrl = `https://weibo.com/tv/show/${fid}`;
  return {
    anchor: chosen.anchor,
    info: { externalId: fid, canonicalUrl, observedUrl: canonicalUrl, kind: "video" },
    hasVideoLink,
  };
}

/** Pick the status permalink of the quoted (reposted) original. */
function quotedPermalink(node: HTMLElement): Permalink | null {
  // The quoted status may itself be an <article> nested in the quote wrapper.
  // `weiboLinkCandidates` drops any anchor inside a nested <article> (it is
  // right for the outer card, whose own permalink precedes the quote), so scan
  // the quote node's anchors directly here.
  const links: WeiboLink[] = [];
  for (const anchor of Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const quote = anchor.closest(QUOTE_SELECTOR);
    if (quote && quote !== node && node.contains(quote)) continue;
    const info = parsePermalink(anchor.href, "weibo");
    if (info) links.push({ anchor, info });
  }
  const status = links.find((link) => link.info.kind !== "video") ?? links[0];
  if (!status) return null;
  if (status.info.kind === "video") {
    const canonicalUrl = `https://weibo.com/tv/show/${status.info.externalId}`;
    return { ...status.info, canonicalUrl, observedUrl: canonicalUrl };
  }
  const uid = statusUidOf(status.anchor);
  const mid = status.info.externalId;
  return {
    ...status.info,
    canonicalUrl: uid ? `https://weibo.com/${uid}/${mid}` : `https://weibo.com/detail/${mid}`,
  };
}

/** The avatar can live outside the nickname link, so scan the whole header. */
function avatarOf(element: HTMLElement): string | undefined {
  const image = Array.from(element.querySelectorAll<HTMLImageElement>("img")).find((node) => {
    if (inNestedQuote(node, element)) return false;
    if (/face\.t\.sinajs|\/expression\//i.test(node.getAttribute("src") ?? "")) return false;
    if (/^\[.+\]$/.test(node.getAttribute("alt") ?? "")) return false;
    const hint = `${typeof node.className === "string" ? node.className : ""} ${node.getAttribute("src") ?? ""}`;
    if (/avatar|woo-avatar|profile|head/i.test(hint)) return true;
    const width = Number(node.getAttribute("width") ?? 0);
    const height = Number(node.getAttribute("height") ?? 0);
    return width > 0 && height > 0 && width <= 64 && height <= 64;
  });
  const src = image?.currentSrc || image?.src;
  if (!src || /^data:|^blob:/i.test(src)) return undefined;
  if (/\/1x1|pixel\.(?:gif|png)/i.test(src)) return undefined;
  return src;
}

/**
 * A verified / official account shows a V badge over the avatar or next to the
 * nickname. Weibo's layout has changed repeatedly, so accept semantic hints
 * (class/aria/title/svg/inline-image) in the header only. Membership badges
 * (`woo-icon-vipimg`, vip_7.png, "微博会员") are NOT verification: checking
 * `woo`/`V` loosely flagged every VIP member.
 */
function verifiedOf(element: HTMLElement, quoted: WeiboQuote | null): boolean {
  const body = bodyNodeOf(element, quoted);
  const membership = /vipimg|\bvip\d*\b|\bsvip\d*\b|\bvvip\d*\b|微博会员|微博會員|会员|會員/i;
  const isMemberHint = (raw: string): boolean =>
    membership.test(raw) && !/(?:认证|認證|verified?|verification)/i.test(raw);
  const badgeText =
    /^(?:V|V认证|V認證|认证|認證|大V|蓝V|藍V|黄V|黃V|红V|紅V|金V|橙V|官方认证|官方認證|微博认证|微博認證)$/i;
  const verifiedClass = new RegExp(
    [
      "(?:^|[^a-z0-9])(?:verified?|verification)(?:$|[^a-z0-9])",
      "(?:^|[^a-z0-9])v[-_]?(?:blue|yellow|gold|orange|red|purple)(?:$|[^a-z0-9])",
      "(?:^|[^a-z0-9])v[-_]?(?:badge|mark)(?:$|[^a-z0-9])",
      "(?:^|[^a-z0-9])icon[-_]?v(?:erified)?(?:$|[^a-z0-9])",
      "(?:^|[^a-z0-9])(?:badge|avatar)[-_]?(?:v|verified?|verification|badge)(?:$|[^a-z0-9])",
      "verify[-_]?(?:icon|badge|mark)",
    ].join("|"),
    "i",
  );
  const verifiedAttr =
    /(?:认证|認證|已认证|已認證|个人认证|個人認證|机构认证|機構認證|官方认证|官方認證|微博认证|微博認證|verified?|verification|official\s*account)/i;
  const verifiedUse =
    /(?:verified?|v[-_]?(?:blue|yellow|gold|orange|red|purple|badge|mark)|icon[-_]?v(?:erified)?(?:$|[^a-z]))/i;

  const nodes = Array.from(element.querySelectorAll<HTMLElement>("*"));
  for (const node of nodes) {
    if (node === body) continue;
    if (body && body.contains(node)) continue;
    if (inNestedQuote(node, element)) continue;
    if (node.closest("script, style, noscript, template")) continue;
    const cls = node.getAttribute("class") ?? "";
    if (!isMemberHint(cls) && verifiedClass.test(cls)) return true;
    for (const attr of ["aria-label", "title", "data-title", "data-original-title", "data-tooltip", "alt"]) {
      const value = normalizeWhitespace(node.getAttribute(attr) ?? "");
      if (!value || isMemberHint(value)) continue;
      if (verifiedAttr.test(value) || (value.length <= 12 && badgeText.test(value))) return true;
    }
    if (/^(?:true|1|yes)$/i.test(node.getAttribute("data-verified") ?? "")) return true;
    if (/^(?:v|verified|official|认证|認證)$/i.test(node.getAttribute("data-badge") ?? "")) return true;
    const style = node.getAttribute("style") ?? "";
    if (
      style &&
      /(?:verified?|v(?:blue|yellow|gold|orange|red)|v[-_]?(?:badge|icon)|verify|badge[-_]?v)/i.test(style) &&
      !isMemberHint(style)
    ) {
      return true;
    }
    for (const attr of Array.from(node.attributes)) {
      if (!attr.name.toLowerCase().startsWith("data-")) continue;
      if (!/verified|badge|vtype/i.test(attr.name)) continue;
      if (/^(?:true|1|yes|verified|v|official|blue|yellow|gold|orange|red)$/i.test(attr.value)) return true;
    }
    if (["use", "img", "image", "source"].includes(node.tagName.toLowerCase())) {
      const ref = ["xlink:href", "href", "src", "data-src"]
        .map((name) => node.getAttribute(name) ?? "")
        .find((value) => value && verifiedUse.test(value) && !isMemberHint(value));
      if (ref) return true;
    }
    if (node.tagName.toLowerCase() === "use") {
      for (const attr of Array.from(node.attributes)) {
        if (verifiedUse.test(attr.value) && !isMemberHint(attr.value)) return true;
      }
    }
    if (node.children.length === 0) {
      const text = normalizeWhitespace(node.textContent ?? "");
      if (text && text.length <= 8 && badgeText.test(text)) return true;
    }
  }
  return false;
}

function authorOf(element: HTMLElement, quoted: WeiboQuote | null) {
  // Super-topic posts have no _name_ header: the author sits in a plain /u/
  // anchor ("@nick") under the topic chip, and the avatar links to /p/.
  const profileLinks = Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href*="/u/"]')).filter(
    (node) => !inNestedQuote(node, element),
  );
  const link = profileLinks.find((node) => normalizeWhitespace(node.textContent || "").length > 0) ?? profileLinks[0];
  // s.weibo.com uses a plain `a.name[nick-name]` anchor instead of the hashed
  // `_name_` class, and the tv/show caption puts the display name in
  // `User_h3 … > .star-autocut` with no profile link at all. A quoted status
  // may carry the same classes, so keep them out of the outer author lookup.
  const nick = Array.from(
    element.querySelectorAll<HTMLElement>(
      '[class*="_name_"], [class*="_nick_"], a.name[nick-name], a.name[href*="weibo.com/"], [class*="User_h3"]',
    ),
  ).find((node) => !inNestedQuote(node, element) && !(quoted?.node.contains(node) ?? false));
  const name = (
    normalizeWhitespace(nick?.textContent ?? "") ||
    normalizeWhitespace(link?.textContent ?? "") ||
    normalizeWhitespace(link?.getAttribute("aria-label") ?? "")
  ).replace(/^@+/, "");
  const uid =
    link?.href.match(/\/u\/(\d+)/)?.[1] ??
    nick?.closest<HTMLAnchorElement>("a[href]")?.href.match(/weibo\.com\/(?:u\/)?(\d{5,})(?:[/?#]|$)/)?.[1] ??
    element.querySelector<HTMLAnchorElement>('a[href*="weibo.com/"]')?.href.match(
      /weibo\.com\/(?:u\/)?(\d{5,})(?:[/?#]|$)/,
    )?.[1];
  const verified = verifiedOf(element, quoted);
  return {
    name: name || "Unknown",
    handle: uid,
    url: uid ? `https://weibo.com/u/${uid}` : undefined,
    avatar: avatarOf(element),
    id: uid,
    ...(verified ? { verified: true } : {}),
  };
}
export { inNestedQuote, isWeiboVideoPage, isWeiboVideoDetailPage, TV_DETAIL_SELECTOR, isWeiboDetailPage, outermost, hasStatusLink, weiboLinkCandidates, statusUidOf, chooseWeiboLink, quotedPermalink, avatarOf, verifiedOf, authorOf };
export type { WeiboLink };
