import type { Platform, ProfileDraft, CapturedProfile, PostContext } from "./types";
import { normalizeForSearch } from "./search";
import { normalizeWhitespace } from "./text";
import { safeHttpUrl } from "./url";
import { isPlatformGeneratedAlt } from "./capture/alt-text";
import {
  AUTH_CHROME_LABELS,
  ACTION_LABELS,
  FRIEND_NOUNS,
  FOLLOWER_NOUNS,
  FOLLOWING_NOUNS,
  MORE_LABELS,
  TRANSLATION_LABELS,
  UI_ACTION_LABEL_RE,
  escapeRegExp,
  isMoreLabel,
} from "./ui-vocab";

/**
 * Author/profile pages are first-class records.
 *
 * People come back with "that photographer I looked at last week" far more
 * often than with a specific post. A profile visit is cheap to record: the
 * page itself already exposes the name, handle, avatar, bio and follower
 * count, and the content script can measure how long it stayed in front.
 */

const RESERVED: Record<string, Set<string>> = {
  facebook: new Set([
    "home.php",
    "watch",
    "groups",
    "marketplace",
    "reels",
    "stories",
    "saved",
    "friends",
    "notifications",
    "settings",
    "messages",
    "events",
    "gaming",
    "videos",
    "photos",
    "about",
    "help",
    "login",
    "policies",
    "search",
    "feeds",
    "bookmarks",
    "memories",
    "ads",
    "business",
    "fundraisers",
    "weather",
    "people",
    "photo",
    "explore",
    "hashtag",
    "permalink.php",
    "story.php",
    "share",
    "reel",
    "l.php",
  ]),
  instagram: new Set([
    "explore",
    "search",
    "reels",
    "reel",
    "stories",
    "direct",
    "accounts",
    "p",
    "tv",
    "about",
    "developer",
    "legal",
    "directory",
    "emoji",
    "challenges",
    "session",
    "web",
    "api",
    "graphql",
    "static",
  ]),
  threads: new Set(["search", "saved", "activity", "settings", "login", "explore", "post", "t"]),
  x: new Set([
    "home",
    "explore",
    "notifications",
    "messages",
    "i",
    "search",
    "settings",
    "compose",
    "jobs",
    "premium",
    "account",
    "login",
    "logout",
    "intent",
    "share",
    "hashtag",
    "lists",
    "communities",
    "newsletter",
    "tos",
    "privacy",
  ]),
  xiaohongshu: new Set(["explore", "search_result", "user", "notification", "login"]),
  reddit: new Set(["r", "user", "u", "settings", "login", "register", "search", "submit"]),
  web: new Set(),
};

export interface ProfileLocation {
  platform: Platform;
  handle: string;
  url: string;
}

function cleanPath(url: URL): string {
  return url.pathname.replace(/\/+$/, "") || "/";
}

/** Detect "this page is a profile/author page" from its URL alone. */
export function profileLocation(rawUrl: string, platform: Platform): ProfileLocation | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const path = cleanPath(url);
  const parts = path.split("/").filter(Boolean);
  const reserved = RESERVED[platform] ?? RESERVED.web!;

  if (platform === "facebook") {
    if (path === "/profile.php") {
      const id = url.searchParams.get("id");
      if (!id) return null;
      return { platform, handle: `profile.php?id=${id}`, url: `https://www.facebook.com/${path}?id=${id}` };
    }
    const people = path.match(/^\/people\/([^/]+)\/(\d+)/);
    if (people) {
      const handle = `${people[1]}-${people[2]}`;
      return { platform, handle, url: `https://www.facebook.com/people/${people[1]}/${people[2]}/` };
    }
    if (parts.length === 1 && !reserved.has(parts[0]!.toLowerCase())) {
      return {
        platform,
        handle: parts[0]!,
        url: `https://www.facebook.com/${parts[0]}/`,
      };
    }
    return null;
  }

  if (platform === "instagram") {
    if (parts.length === 1 && !reserved.has(parts[0]!.toLowerCase())) {
      return { platform, handle: parts[0]!, url: `https://www.instagram.com/${parts[0]}/` };
    }
    return null;
  }

  if (platform === "threads") {
    const match = path.match(/^\/@([^/]+)$/);
    if (match) return { platform, handle: match[1]!, url: `https://www.threads.com/@${match[1]}` };
    return null;
  }

  if (platform === "x") {
    if (parts.length === 1 && !reserved.has(parts[0]!.toLowerCase())) {
      return { platform, handle: parts[0]!, url: `https://x.com/${parts[0]}` };
    }
    return null;
  }

  if (platform === "xiaohongshu") {
    const match = path.match(/^\/user\/profile\/([A-Za-z0-9]+)/);
    if (match) {
      const host = url.hostname.includes("rednote") ? "www.rednote.com" : "www.xiaohongshu.com";
      return { platform, handle: match[1]!, url: `https://${host}/user/profile/${match[1]}` };
    }
    return null;
  }

  if (platform === "reddit") {
    const match = path.match(/^\/(?:user|u)\/([^/]+)/);
    if (match) return { platform, handle: match[1]!, url: `https://www.reddit.com/user/${match[1]}/` };
    return null;
  }

  if (platform === "bluesky") {
    const match = path.match(/^\/profile\/([^/]+)$/);
    if (match) {
      return {
        platform,
        handle: match[1]!,
        url: `https://bsky.app/profile/${match[1]!}`,
      };
    }
    return null;
  }

  if (platform === "youtube") {
    const handleMatch = path.match(/^\/@([^/]+)(?:\/[^/]+)?$/);
    if (handleMatch) {
      let handle = handleMatch[1]!;
      try {
        handle = decodeURIComponent(handle);
      } catch {
        /* Keep the raw path segment. */
      }
      return { platform, handle, url: `https://www.youtube.com/@${handle}` };
    }
    const channelMatch = path.match(/^\/channel\/([^/]+)(?:\/[^/]+)?$/);
    if (channelMatch) {
      return {
        platform,
        handle: channelMatch[1]!,
        url: `https://www.youtube.com/channel/${channelMatch[1]!}`,
      };
    }
    const namedMatch = path.match(/^\/(c|user)\/([^/]+)(?:\/[^/]+)?$/);
    if (namedMatch) {
      let handle = namedMatch[2]!;
      try {
        handle = decodeURIComponent(handle);
      } catch {
        /* Keep the raw path segment. */
      }
      return { platform, handle, url: `https://www.youtube.com/${namedMatch[1]!}/${handle}` };
    }
    return null;
  }

  return null;
}

const FOLLOWER_WORDS_SORTED = [...FOLLOWER_NOUNS]
  .sort((left, right) => right.length - left.length)
  .map(escapeRegExp);
// CJK labels run directly after a counter/particle ("<count> 位訂閱者"), so this
// presence check does not require word boundaries around non-Latin nouns.
const FOLLOWER_WORD_RE = new RegExp(FOLLOWER_WORDS_SORTED.join("|"), "iu");

/** Count units in the languages where the sites abbreviate large counts. */
const COUNT_UNIT_WORDS = [
  "十億", "十亿", "千萬", "千万", "百萬", "百万", "千瓦", "billion", "million", "thousand",
  "milliard", "milliards", "miljoen", "milhões", "milhoes", "milhão", "milhao",
  "millones", "millón", "millon", "milyar", "milyon", "miliar", "juta",
  "nghìn", "nghin", "triệu", "trieu", "tỷ", "ty", "mld", "mrd", "mio", "mn", "bn",
  "rb", "jt", "tr", "тыс", "млн", "млрд", "тис", "τρισ", "εκ", "δις",
  "萬", "万", "億", "亿", "千", "k", "m", "b",
].sort((left, right) => right.length - left.length).map(escapeRegExp);
const COUNT_UNIT_RE_SRC = COUNT_UNIT_WORDS.join("|");

/**
 * Parse follower text in the interface languages the platforms ship.
 * "<count> 位粉絲" / "<count> Followers" / "<count> 粉丝" / "<count> Mio. Follower" /
 * "<count> 則帖子" (ignored).
 */
export function parseFollowerLabel(text: string): { label: string; count?: number } | null {
  const match = text.match(
    new RegExp(
      `([\\d.,]+)\\s*(?:(?:${COUNT_UNIT_RE_SRC})\\.?)?\\s*` +
        `(?:(?:位|人|名|명|명의|kullanıcı|usuarios?|personas?|membros?|people|persons?)\\s*)?` +
        `(?:${FOLLOWER_WORDS_SORTED.join("|")})`,
      "iu",
    ),
  );
  if (!match) return null;
  const label = normalizeWhitespace(match[0]);
  const base = parseCompactNumber(match[1]!);
  if (!Number.isFinite(base)) return { label };
  const remainder = match[0].slice(match[1]!.length).trim();
  const unit = remainder.match(new RegExp(`^(?:${COUNT_UNIT_RE_SRC})`, "iu"))?.[0]?.toLowerCase();
  const multipliers: Record<string, number> = {
    k: 1_000,
    thousand: 1_000,
    rb: 1_000,
    тыс: 1_000,
    тис: 1_000,
    bin: 1_000,
    nghìn: 1_000,
    nghin: 1_000,
    千: 1_000,
    m: 1_000_000,
    million: 1_000_000,
    millions: 1_000_000,
    miljoen: 1_000_000,
    mio: 1_000_000,
    mn: 1_000_000,
    millones: 1_000_000,
    millón: 1_000_000,
    millon: 1_000_000,
    milhões: 1_000_000,
    milhoes: 1_000_000,
    milhão: 1_000_000,
    milhao: 1_000_000,
    triệu: 1_000_000,
    trieu: 1_000_000,
    jt: 1_000_000,
    млн: 1_000_000,
    百萬: 1_000_000,
    百万: 1_000_000,
    b: 1_000_000_000,
    billion: 1_000_000_000,
    bn: 1_000_000_000,
    mld: 1_000_000_000,
    mrd: 1_000_000_000,
    milliard: 1_000_000_000,
    milliards: 1_000_000_000,
    milyar: 1_000_000_000,
    miliar: 1_000_000_000,
    miljard: 1_000_000_000,
    tỷ: 1_000_000_000,
    ty: 1_000_000_000,
    млрд: 1_000_000_000,
    十億: 1_000_000_000,
    十亿: 1_000_000_000,
    千萬: 10_000_000,
    千万: 10_000_000,
    億: 100_000_000,
    亿: 100_000_000,
    萬: 10_000,
    万: 10_000,
  };
  const count = unit ? Math.round(base * (multipliers[unit] ?? 1)) : Math.round(base);
  return { label, count };
}

/** Parse "1,234.5", "1.234,5" and "1,2" without guessing the wrong decimal mark. */
function parseCompactNumber(raw: string): number {
  const value = raw.trim();
  if (!value) return Number.NaN;
  const lastComma = value.lastIndexOf(",");
  const lastDot = value.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) return Number.parseFloat(value.replace(/\./g, "").replace(",", "."));
    return Number.parseFloat(value.replace(/,/g, ""));
  }
  if (lastComma !== -1) {
    const after = value.length - lastComma - 1;
    if ((value.match(/,/g) ?? []).length === 1 && after !== 3) return Number.parseFloat(value.replace(",", "."));
    return Number.parseFloat(value.replace(/,/g, ""));
  }
  if (lastDot !== -1) {
    const after = value.length - lastDot - 1;
    if ((value.match(/\./g) ?? []).length > 1 || after === 3) return Number.parseFloat(value.replace(/\./g, ""));
    return Number.parseFloat(value);
  }
  return Number.parseFloat(value);
}

/**
 * YouTube renders the subscriber count as two visual numbers ("<count> <count>")
 * and keeps the wording in an aria-label ("<count> 位訂閱者及 <count> 部影片").
 * Read that accessible label rather than the visible text.
 */
function youtubeFollowerLabel(document: Document): { label: string; count?: number } | null {
  for (const element of document.querySelectorAll<HTMLElement>("[aria-label]")) {
    const label = element.getAttribute("aria-label") ?? "";
    if (!FOLLOWER_WORD_RE.test(label)) continue;
    const parsed = parseFollowerLabel(label);
    if (parsed) return parsed;
  }
  return null;
}

function facebookLines(document: Document): string[] {
  return (document.body?.innerText ?? "")
    .split("\n")
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean);
}

/**
 * Facebook profiles expose no og:title/og:description to the DOM (the page
 * shell's <title> is just "Facebook"). Pages show a follower row
 * ("Example Org … 28M followers"), while personal profiles show a friend row
 * ("<count> friends" / "49 friends • 11 mutual") instead — the display name sits
 * on the line above either row. Some layouts only expose a page heading.
 */
const PEOPLE_WORDS_SORTED = [...FOLLOWER_NOUNS, ...FRIEND_NOUNS]
  .sort((left, right) => right.length - left.length)
  .map(escapeRegExp);
const FACEBOOK_STATS = new RegExp(
  `^[\\d.,]+\\s*(?:(?:${COUNT_UNIT_RE_SRC})\\.?\\s*)?(?:${PEOPLE_WORDS_SORTED.join("|")})\\b`,
  "iu",
);

const FACEBOOK_CHROME_EXTRA =
  /^(?:number of unread notifications|search|message|contact us|call now|email|send message|add to story|edit profile|edit cover photo|share a thought\.{0,3}|add a story|create story)$/iu;

function isFacebookChromeLine(line: string): boolean {
  return /^\d+$/.test(line) || UI_ACTION_LABEL_RE.test(line) || FACEBOOK_CHROME_EXTRA.test(line);
}

const FACEBOOK_STATS_SAME_LINE = new RegExp(
  `^(.{1,120}?)\\s+[\\d.,]+\\s*(?:(?:${COUNT_UNIT_RE_SRC})\\.?\\s*)?(?:${PEOPLE_WORDS_SORTED.join("|")})\\b`,
  "iu",
);

function facebookName(document: Document): string {
  const lines = facebookLines(document);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!FACEBOOK_STATS.test(line)) continue;
    // Same-line form: "Example Org 28M followers • 52 following" / "Example User 132 friends".
    const sameLine = line.match(FACEBOOK_STATS_SAME_LINE);
    if (sameLine?.[1]) return sameLine[1];
    // Normal form: the name sits on the line above the stats.
    for (let above = index - 1; above >= 0; above -= 1) {
      const candidate = lines[above]!;
      if (isFacebookChromeLine(candidate)) continue;
      if (candidate.length >= 2) return candidate;
    }
  }
  const heading = normalizeWhitespace(document.querySelector("h1")?.textContent ?? "");
  if (heading.length >= 2 && !/^facebook$/i.test(heading)) return heading;
  return "";
}

/**
 * Facebook keeps the profile bio on a free-text line after the stats row and
 * its action buttons ("Message", "Follow", "Contact us", "Learn more"), and
 * before the page category ("TV show", "Media/news company"). Personal
 * profiles usually have no bio at all: the next line is "Add to story",
 * "Friends" or a location, so stop instead of inventing one.
 */
export function facebookBio(document: Document): string {
  const lines = facebookLines(document);
  const start = lines.findIndex((line) => FACEBOOK_STATS.test(line));
  if (start === -1) return "";
  const boundary = new RegExp(
    `^(?:${Array.from(
      new Set([
        ...MORE_LABELS,
        ...FOLLOWER_NOUNS,
        ...FOLLOWING_NOUNS,
        ...FRIEND_NOUNS,
        ...ACTION_LABELS,
        ...AUTH_CHROME_LABELS,
        ...TRANSLATION_LABELS,
        "all", "about", "photos", "photo", "videos", "video", "reels", "reel", "posts", "post",
        "check-ins", "details", "featured", "highlights", "tv show", "media/news company",
        "public figure", "artist", "author", "brand", "business", "company", "organisation",
        "organization", "community", "interest", "website", "gaming video creator",
        "video creator", "digital creator",
        "todo", "tous", "alle", "tutti", "todos", "alles", "wszystkie", "все", "усі", "tümü",
        "tất cả", "semua", "الكل", "ทั้งหมด", "すべて", "전체",
        "información", "à propos", "info", "über", "chi siamo", "sobre", "over", "о себе", "про",
        "hakkında", "giới thiệu", "tentang", "نبذة عن", "เกี่ยวกับ", "概要", "소개",
        "fotos", "photos", "foto", "zdjęcia", "фото", "ảnh", "صور", "รูปภาพ", "写真", "사진",
        "vídeos", "vidéos", "videos", "vídeo", "видео", "відео", "videolar", "วิดีโอ", "動画", "동영상",
        "publicaciones", "publications", "beiträge", "pubblicazioni", "publicações", "posty",
        "публикации", "публікації", "gönderiler", "bài viết", "postingan", "منشورات", "โพสต์", "投稿", "게시물",
        "threads", "hilos", "fils", "スレッド", "스레드", "串文",
      ].map(escapeRegExp)),
    ).join("|")})$`,
    "iu",
  );
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (isFacebookChromeLine(line)) continue;
    if (boundary.test(line)) return "";
    if (line.length < 12) return "";
    return line.slice(0, 400);
  }
  return "";
}

const THREADS_STAT_WORD_SRC = [
  ...FOLLOWER_WORDS_SORTED,
  ...["threads", "thread", "hilos", "hilo", "fils", "fil", "スレッド", "スレッド数", "스레드", "串文", "帖子", "貼文", "contribuciones", "contributions"].map(escapeRegExp),
].join("|");
const THREADS_INVITE_LINE_RE =
  /\s*\.?\s*(?:See the latest conversations with|Descubre las últimas conversaciones con|Découvrez les dernières conversations avec|Entdecke die neuesten Unterhaltungen mit|Scopri le ultime conversazioni con|Confira as conversas mais recentes com|Bekijk de nieuwste gesprekken met|Zobacz najnowsze rozmowy z|Посмотрите последние беседы с|Son sohbetlere göz at|Xem các cuộc trò chuyện mới nhất với|Lihat percakapan terbaru dengan|شاهد أحدث المحادثات مع|ดูกิจกรรมสนทนาล่าสุดกับ|最新の会話を見る|최신 대화 보기) @[\w.]+\s*\.?\s*$/iu;
const THREADS_COUNT_ONLY_RE = new RegExp(
  `^[\\d.,]+\\s*(?:(?:${COUNT_UNIT_RE_SRC})\\.?\\s*)?(?:${THREADS_STAT_WORD_SRC})\\.?$`,
  "iu",
);

/**
 * A Threads login-wall title starts with the brand ("Threads • …") but has
 * no profile handle. Live captures are judged by the DOM evidence in
 * isThreadsLoginWall.
 */
const THREADS_LOGIN_TITLE_RE = /^threads\s*[•·]/iu;

/** Whether a stored name is the brand-first Threads login-wall title. */
export function isThreadsLoginWallName(name: string): boolean {
  return THREADS_LOGIN_TITLE_RE.test(normalizeWhitespace(name));
}

/**
 * Threads exposes a profile bio only through og:description, prefixed with
 * its follower/thread counts and suffixed with a standard invite line, e.g.
 * "<count> followers • <count> threads • <bio>.
 * See the latest conversations with @example." Strip both so the bio alone is
 * stored instead of relying on the generic "must not start with a digit"
 * filter (which rejects the raw description because it starts with "5.8M").
 */
export function threadsBio(document: Document): string {
  let text = normalizeWhitespace(meta(document, "og:description") || meta(document, "description"));
  if (!text) return "";
  // The stats can appear in either order (and some profiles omit one).
  const statPrefix = new RegExp(
    `^[\\d.,]+\\s*(?:(?:${COUNT_UNIT_RE_SRC})\\.?\\s*)?` +
      `(?:${THREADS_STAT_WORD_SRC})\\s*(?:[•·]|\\.)\\s*`,
    "iu",
  );
  for (let index = 0; index < 2; index += 1) {
    const stripped = text.replace(statPrefix, "");
    if (stripped === text) break;
    text = stripped;
  }
  const cleaned = text.replace(THREADS_INVITE_LINE_RE, "").trim();
  return THREADS_COUNT_ONLY_RE.test(cleaned) ? "" : cleaned;
}

/**
 * Facebook draws profile photographs with an inline <svg> whose <image>
 * carries the fbcdn URL — there is no <img> in the profile header. The
 * biggest one is the 168px profile picture; the 40px one in the top bar is
 * the logged-in viewer's own avatar and the 32px ones are friends.
 */
function facebookSvgImageSize(image: Element): number {
  const svg = image.closest("svg");
  const sizes: number[] = [];
  for (const node of [svg, image]) {
    if (!node) continue;
    const style = node.getAttribute("style") ?? "";
    for (const match of style.matchAll(/(?:width|height)\s*:\s*(\d+(?:\.\d+)?)px/gi)) {
      sizes.push(Number.parseFloat(match[1]!));
    }
    for (const attribute of ["width", "height"]) {
      const value = Number.parseFloat(node.getAttribute(attribute) ?? "");
      if (Number.isFinite(value)) sizes.push(value);
    }
  }
  const rect = svg?.getBoundingClientRect();
  if (rect) sizes.push(rect.width, rect.height);
  return Math.max(0, ...sizes.filter((value) => Number.isFinite(value)));
}

function facebookAvatars(document: Document): string[] {
  return Array.from(document.querySelectorAll<Element>("svg image"))
    .map((image) => ({
      src: image.getAttribute("href") ?? image.getAttribute("xlink:href") ?? "",
      size: facebookSvgImageSize(image),
    }))
    .filter((candidate) => /^https?:/i.test(candidate.src))
    .sort((left, right) => right.size - left.size)
    .map((candidate) => candidate.src);
}

function meta(document: Document, name: string): string {
  const node =
    document.querySelector(`meta[property="${name}"]`) ??
    document.querySelector(`meta[name="${name}"]`) ??
    document.querySelector(`meta[itemprop="${name}"]`);
  return normalizeWhitespace(node?.getAttribute("content") ?? "");
}

function firstText(document: Document, selectors: string[]): string {
  for (const selector of selectors) {
    const node = document.querySelector<HTMLElement>(selector);
    const text = normalizeWhitespace(node?.innerText || node?.textContent || "");
    if (text) return text;
  }
  return "";
}

const PROFILE_STAT_LINE_RE = new RegExp(
  `\\b(?:followers?|following|posts?)\\b|(?:粉絲|粉丝|追蹤|追踪|貼文|贴文|則貼文|则贴文|追蹤者|追踪者|追蹤中|追踪中|フォロワー|フォロー中|投稿|팔로워|팔로잉|게시물|seguidores|siguiendo|publicaciones|abonnés|abonnements|publications|abonnenten|gefolgt|beiträge|follower|seguiti|post|seguidores|seguindo|publicações|volgers|volgend|berichten|obserwujący|obserwowani|posty|подписчик|подписки|публикаци|takipçi|takip|gönderi|người theo dõi|đang theo dõi|bài viết|pengikut|mengikuti|kiriman|متابع|يتابع|منشورات|ผู้ติดตาม|กำลังติดตาม|โพสต์|フォロワー|フォロー中|投稿|팔로워|팔로잉|게시물)`,
  "iu",
);

function isProfileStatLine(line: string): boolean {
  return /^\d[\d,.]*$/u.test(line) || PROFILE_STAT_LINE_RE.test(line);
}

/** Only numeric stat rows belong to Instagram's header stats. */
function isInstagramStatLine(line: string): boolean {
  return /^\d/.test(line) && isProfileStatLine(line);
}

const INSTAGRAM_FOLLOWED_BY_SRC = [
  "followed by", "le siguen", "seguido por", "suivi par", "suivie par", "suivis par",
  "seguito da", "gevolgd door", "obserwowany przez", "obserwowana przez", "obserwowani przez",
  "подписаны", "подписан", "takip ediyor", "takip eden", "được theo dõi bởi", "diikuti oleh",
  "يتابعه", "يتابعها", "ติดตามโดย", "フォローされています", "팔로우",
].map(escapeRegExp).join("|");
const INSTAGRAM_FOLLOWED_BY_PREFIX_RE = new RegExp(`^(?:${INSTAGRAM_FOLLOWED_BY_SRC})`, "iu");
const INSTAGRAM_FOLLOWED_BY_ANYWHERE_RE = new RegExp(`(?:^|\\s)(?:${INSTAGRAM_FOLLOWED_BY_SRC})`, "iu");
const INSTAGRAM_BIO_FOOTER_RE = /\bMeta\s+About\s+Blog\s+Jobs\s+Help\s+API\s+Privacy\s+Terms\b/i;
const INSTAGRAM_BIO_NAV_RE = /^Messages\s+Search\s+Notifications(?:\s+Profile)?\s+Create new Post\b/i;

/**
 * Instagram puts the bio in a cluttered header; scraping the whole header
 * drags navigation labels into the record. Walk the text lines instead: the
 * stats row ends with "following", the bio follows, and the handle (or
 * "Followed by…") closes it.
 */
export function instagramBio(document: Document, handle: string): string {
  const target = bareHandle(handle);
  if (!target) return "";
  const toLines = (text: string): string[] =>
    text
      .split("\n")
      .map((line) => normalizeWhitespace(line))
      .filter(Boolean);
  // Prefer the profile <header>: it excludes unread badges / feed content and
  // still contains the whole bio, while `body` can start with a notification
  // count that used to be mistaken for the stats row.
  const headerLines = Array.from(document.querySelectorAll<HTMLElement>("header"))
    .map((header) => toLines(header.innerText ?? ""))
    .find(
      (lines) =>
        lines.some((line) => bareHandle(line) === target) && lines.some(isInstagramStatLine),
    );
  const lines = headerLines ?? toLines(document.body?.innerText ?? "");
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (bareHandle(lines[index]!) !== target) continue;
    // Anchor to the current handle and require a numeric stats row nearby;
    // otherwise the same word in a post or another account's header wins.
    if (lines.slice(index + 1, index + 12).some(isInstagramStatLine)) {
      start = index;
      break;
    }
  }
  if (start === -1) return "";
  let index = start + 1;
  let sawStats = false;
  for (; index < lines.length; index += 1) {
    if (isInstagramStatLine(lines[index]!)) {
      sawStats = true;
      continue;
    }
    if (sawStats) break;
    if (index - start > 12) return "";
  }
  if (!sawStats) return "";
  const bio: string[] = [];
  const closesBio = new RegExp(
    "^(?:" +
      [
        "followed by", "le siguen", "seguido por", "suivi par", "suivie par", "suivis par",
        "followed by", "gefällt", "folgen", "seguito da", "seguidores", "seguido por",
        "gevolgd door", "obserwowany przez", "obserwowana przez", "obserwowani przez",
        "подписаны", "подписан", "takip ediyor", "takip eden", "được theo dõi bởi",
        "diikuti oleh", "يتابعه", "يتابعها", "ติดตามโดย", "フォローされています", "フォロー中",
        "팔로우", "message", "mensaje", "envoyer un message", "nachricht", "messaggio",
        "mensagem", "bericht", "wiadomość", "сообщение", "повідомлення", "mesaj", "tin nhắn",
        "pesan", "رسالة", "ข้อความ", "メッセージ", "메시지",
        "follow", "following", "seguir", "siguiendo", "suivre", "abonné", "abonnée", "abonnement",
        "abonnieren", "gefolgt", "segui", "segui già", "seguindo", "seguir", "volgen", "volgend",
        "obserwuj", "obserwowani", "подписаться", "вы подписаны", "takip et", "takip ediliyor",
        "theo dõi", "mengikuti", "ikuti", "متابعة", "يتابع", "ติดตาม", "フォロー", "フォローする", "팔로우", "팔로잉",
        "追蹤", "追踪", "已追蹤", "已追踪", "關注", "关注", "已關注", "已关注",
      ].map(escapeRegExp).join("|") +
      ")$",
    "iu",
  );
  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (bareHandle(line) === target || closesBio.test(line)) break;
    if (INSTAGRAM_FOLLOWED_BY_PREFIX_RE.test(line)) break;
    if (isMoreLabel(line)) break;
    if (INSTAGRAM_BIO_FOOTER_RE.test(line) || INSTAGRAM_BIO_NAV_RE.test(line)) break;
    bio.push(line);
    if (bio.join(" ").length > 400) break;
  }
  return normalizeWhitespace(bio.join(" ")).slice(0, 400);
}

/**
 * SPA sites leave the previous page's <title>/og:title in place while the
 * new profile is mounting. Instagram post titles ("Alex on Instagram: …")
 * and bare brand titles ("Instagram") are not names; the handle (or a
 * heading on the hydrated page) is the safe fallback.
 */
const SITE_BRAND_TITLES = new Set([
  "instagram",
  "threads",
  "facebook",
  "youtube",
  "x",
  "twitter",
  "reddit",
  "小红书",
  "xiaohongshu",
  "tiktok",
  "抖音",
  "douyin",
  "weibo",
  "微博",
  "zhihu",
  "知乎",
  "bluesky",
]);

function bareHandle(value: string): string {
  return normalizeWhitespace(value).replace(/^@+/, "").toLowerCase();
}

/** Parse the display name out of page titles like "Alex (@example) • Instagram". */
export function nameFromTitle(title: string, handle: string): string {
  const cleaned = normalizeWhitespace(title)
    .replace(/\s*[|·-]\s*Facebook\s*$/i, "")
    .replace(/\s*-\s*YouTube\s*$/i, "")
    .replace(/\s*\/\s*X\s*$/i, "")
    .replace(/\s+on\s+(?:Instagram|Threads|X)\s*$/i, "")
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/\s*•\s*Instagram.*$/i, "")
    .replace(/\s*•\s*Threads.*$/i, "")
    .replace(/\s*[-–—|·]\s*小红书\s*$/u, "")
    .trim();
  if (!cleaned) return "";
  // Instagram post/Reel metadata: "Fergus Lee on Instagram: \"…\"".
  if (/\bon\s+(?:Instagram|Threads|X)\s*:/i.test(cleaned)) return "";
  // "(@handle)" (a profile without a display name) and "Name (@handle)".
  const handleParen = cleaned.match(/^(.*?)\s*[（(]\s*@([^()（）]+?)\s*[)）]/);
  if (handleParen) {
    if (handle && bareHandle(handleParen[2] ?? "") !== bareHandle(handle)) return "";
    const name = normalizeWhitespace(handleParen[1] ?? "");
    return (name || handle.replace(/^@+/, "")).trim();
  }
  // A Threads login-wall title ("Threads • Log in") has no handle in it; a
  // real profile whose display name happens to start with the brand still
  // carries "(@handle)" and was already handled above.
  if (isThreadsLoginWallName(cleaned)) return "";
  if (handle && bareHandle(cleaned) === bareHandle(handle)) return handle.replace(/^@+/, "");
  const paren = cleaned.match(/^(.+?)\s*[（(]([^()（）]+)[)）]/);
  if (paren && paren[1]) return paren[1].trim();
  if (SITE_BRAND_TITLES.has(cleaned.toLowerCase())) return "";
  return cleaned;
}

/**
 * Old visits stored the raw page title as the display name. Apply the same
 * title cleanup to records already in the archive, but only when the name
 * still carries a title marker — an ordinary display name with parentheses
 * is not a title and must not lose part of itself.
 */
export function repairProfileName(name: string, handle: string): string {
  const original = normalizeWhitespace(name);
  const fallback = normalizeWhitespace(handle).replace(/^@+/, "");
  if (!original) return fallback.slice(0, 200);
  const cleaned = nameFromTitle(original, handle);
  if (!cleaned) return fallback.slice(0, 200) || original.slice(0, 200);
  if (cleaned === original) return original;
  const handleInTitle = !!fallback &&
    new RegExp(`[（(]\\s*@?${escapeRegExp(fallback)}\\s*[)）]`, "i").test(original);
  const titleMarker =
    /^\(\d+\+?\)\s*/.test(original) ||
    /[•·]\s*(?:Instagram|Threads)\b/i.test(original) ||
    /\s[-–—|·]\s*小红书\s*$/u.test(original) ||
    /\bon\s+(?:Instagram|Threads|X)\s*:/i.test(original) ||
    /\s\/\s*X\s*$/i.test(original) ||
    /\s-\s*YouTube\s*$/i.test(original) ||
    /\s[|·-]\s*Facebook\s*$/i.test(original);
  if (handleInTitle || titleMarker || SITE_BRAND_TITLES.has(original.toLowerCase())) {
    return cleaned.slice(0, 200);
  }
  return original;
}

const YOUTUBE_DEFAULT_DESCRIPTIONS = new Set(
  [
    "share your videos with friends, family and the world",
    "share your videos with friends, family, and the world",
    "與好友、家人及全世界分享你的影片",
    "与好友、家人及全世界分享你的视频",
    "与好友、家人和全世界分享你的视频",
    "友達、家族、世界と動画を共有しましょう",
    "친구, 가족 및 전 세계와 비디오를 공유하세요",
    "Partagez vos vidéos avec vos amis, votre famille et le monde entier",
    "Teile deine Videos mit Freunden, Verwandten oder der ganzen Welt",
    "Comparte tus vídeos con amigos, familiares y todo el mundo",
    "Condividi i tuoi video con amici, familiari e tutto il mondo",
    "Compartilhe seus vídeos com amigos, familiares e todo o mundo",
    "Deel je video's met vrienden, familie en de rest van de wereld",
    "Udostępniaj filmy znajomym, rodzinie i całemu światu",
    "Делитесь видео с друзьями, близкими и всем миром",
    "Arkadaşlarınızla, ailenizle ve tüm dünyayla videolarınızı paylaşın",
    "Chia sẻ video của bạn với bạn bè, gia đình và cả thế giới",
    "Bagikan video Anda dengan teman, keluarga, dan seluruh dunia",
    "شارك مقاطع الفيديو الخاصة بك مع الأصدقاء والعائلة والعالم",
    "แชร์วิดีโอของคุณกับเพื่อน ครอบครัว และผู้คนทั่วโลก",
  ].map((value) => value.toLowerCase()),
);
const XIAOHONGSHU_DEFAULT_BIO_RE =
  /(?:来「小红书」查看更多|來「小紅書」查看更多).*(?:分享的视频和笔记|分享的視頻和筆記)/u;

/**
 * Some stored records can contain whatever happened to sit next to the bio: Instagram
 * footer/navigation labels, a followed-by line, Threads count leftovers, or
 * platform-written default descriptions. Trim those without touching real
 * bios. This runs on both fresh extraction and the archive repair pass.
 */
export function repairProfileBio(
  bio: string | undefined,
  platform: Platform,
): string | undefined {
  let value = normalizeWhitespace(bio ?? "");
  if (!value) return undefined;
  if (platform === "instagram") {
    const followedAt = value.search(INSTAGRAM_FOLLOWED_BY_ANYWHERE_RE);
    if (followedAt >= 0) value = value.slice(0, followedAt).trim();
    const footerAt = value.search(INSTAGRAM_BIO_FOOTER_RE);
    if (footerAt >= 0) value = value.slice(0, footerAt).trim();
    if (INSTAGRAM_BIO_NAV_RE.test(value)) return undefined;
  }
  if (platform === "threads") {
    value = value.replace(THREADS_INVITE_LINE_RE, "").trim();
    if (THREADS_COUNT_ONLY_RE.test(value)) return undefined;
  }
  const plain = value.toLowerCase().replace(/[.。]+$/u, "").trim();
  if (platform === "youtube" && YOUTUBE_DEFAULT_DESCRIPTIONS.has(plain)) return undefined;
  if (platform === "xiaohongshu" && XIAOHONGSHU_DEFAULT_BIO_RE.test(value)) return undefined;
  return value || undefined;
}

/**
 * Instagram and Threads leave the display name in the same text block as the
 * handle heading. Only trust it after that heading actually shows the
 * current handle: during a SPA transition the old document can contain the
 * handle in a link while its surrounding text still belongs to the feed.
 */
function profileNameFromDom(document: Document, platform: Platform, handle: string): string {
  if (platform !== "instagram" && platform !== "threads") return "";
  const target = bareHandle(handle);
  if (!target) return "";
  const headings = Array.from(document.querySelectorAll<HTMLElement>("h1, h2, h3"));
  if (!headings.some((heading) => bareHandle(heading.textContent ?? "") === target)) return "";
  const lines = (document.body?.innerText ?? "")
    .split("\n")
    .map((line) => normalizeWhitespace(line))
    .filter(Boolean);
  const start = lines.findIndex((line) => bareHandle(line) === target);
  if (start === -1) return "";
  for (let index = start + 1; index < Math.min(lines.length, start + 12); index += 1) {
    const line = lines[index]!;
    if (bareHandle(line) === target) continue;
    if (isProfileStatLine(line)) break;
    if (/^(?:verified|已驗證|已认证|已認證)$/i.test(line)) continue;
    if (line.length > 80) break;
    return line.slice(0, 200);
  }
  return "";
}

export interface ProfileDom {
  document: Document;
  url: string;
  platform: Platform;
  handle: string;
}

/**
 * Instagram answers an unknown handle with a normal 200 page. That document
 * declares no profile identity (no canonical/og:url), and its main region has
 * only the localized error notice: no profile header, heading or media. Do
 * not match the localized title/body copy, which has already changed
 * ("Profile isn't available" / "Profile無法顯示").
 */
function isInstagramMissingPage(document: Document): boolean {
  const identity =
    meta(document, "og:url").trim() ||
    document.querySelector('link[rel~="canonical"]')?.getAttribute("href")?.trim();
  if (identity) return false;

  const main = document.querySelector("main");
  if (!main) return false;
  return !main.querySelector("header, h1, h2, h3, img, picture, video");
}

/** A URL on the Threads site whose path is its login route. */
function isThreadsLoginUrl(value: string, document: Document): boolean {
  if (!value) return false;
  try {
    const pathname = new URL(value, document.baseURI).pathname.replace(/\/+$/, "");
    return pathname.toLowerCase() === "/login";
  } catch {
    return false;
  }
}

/**
 * Threads can serve its login wall at a profile URL. Its own metadata then
 * declares /login as the canonical/og:url, and the page contains the password
 * sign-in form. Use those structural markers, never the localized title or
 * description (which change with language and also occur in real bios).
 */
function isThreadsLoginWall(document: Document): boolean {
  const canonical =
    document.querySelector('link[rel~="canonical"]')?.getAttribute("href") ?? "";
  if (
    isThreadsLoginUrl(meta(document, "og:url"), document) ||
    isThreadsLoginUrl(canonical, document)
  ) {
    return true;
  }
  const form = document.querySelector("form");
  return Boolean(
    form?.querySelector('input[autocomplete="username"]') &&
      form.querySelector('input[type="password"][autocomplete="current-password"]'),
  );
}

const PROFILE_PICTURE_ALT_RE =
  /(?:profile\s*(?:picture|photo|image)|avatar|大頭貼|頭像|头像|個人檔案相片|個人檔案照片|个人资料照片|プロフィール写真|프로필 사진|foto de perfil|photo de profil|profilbild)/iu;

/**
 * Instagram and Threads can render a new profile's header before the page
 * metadata catches up, and leave the previous profile's og:image in place.
 * A profile-picture element whose alt names the current handle is safer than
 * any page-level image: it cannot be a stale cover, highlight or feed photo.
 */
function targetedProfilePicture(
  document: Document,
  handle: string,
): { src: string; alt: string } | undefined {
  const target = bareHandle(handle);
  if (!target) return undefined;
  for (const image of Array.from(document.querySelectorAll<HTMLImageElement>("img"))) {
    const alt = normalizeWhitespace(image.alt);
    if (
      !alt ||
      !PROFILE_PICTURE_ALT_RE.test(alt) ||
      !alt.toLowerCase().includes(target)
    ) {
      continue;
    }
    const src = image.currentSrc || image.src;
    if (src) return { src, alt };
  }
  return undefined;
}

/**
 * True when the page's canonical/og:url identity still points at another
 * profile, undefined when the document declares no identity to compare.
 */
function metadataMatchesProfile(
  document: Document,
  platform: Platform,
  handle: string,
): boolean | undefined {
  if (platform !== "instagram" && platform !== "threads") return true;
  const target = bareHandle(handle);
  if (!target) return undefined;
  const urls = [
    meta(document, "og:url"),
    document.querySelector('link[rel~="canonical"]')?.getAttribute("href") ?? "",
  ];
  const seen: string[] = [];
  for (const value of urls) {
    const safe = safeHttpUrl(value);
    if (!safe) continue;
    const located = profileLocation(safe, platform);
    if (located?.handle) seen.push(bareHandle(located.handle));
  }
  if (seen.length === 0) return undefined;
  return seen.every((identity) => identity === target);
}

/**
 * Extract a profile draft from an author page. Heuristics, not per-site
 * selectors, so a redesign does not silently kill the profile record.
 */
export function extractProfile(input: ProfileDom): ProfileDraft | null {
  const { document, platform, handle } = input;
  const url = safeHttpUrl(input.url);
  if (!url) return null;
  if (platform === "instagram" && isInstagramMissingPage(document)) return null;
  if (platform === "threads" && isThreadsLoginWall(document)) return null;

  const metadataMatches = metadataMatchesProfile(document, platform, handle);
  const metadataIsStale = metadataMatches === false;
  const title = metadataIsStale
    ? ""
    : meta(document, "og:title") || normalizeWhitespace(document.title);
  const siteName = meta(document, "og:site_name") || new URL(url).hostname.replace(/^www\./, "");
  const description = metadataIsStale
    ? ""
    : meta(document, "og:description") || meta(document, "description");

  const twitterBio = firstText(document, ['[data-testid="UserDescription"]']);
  const igBio = platform === "instagram" ? instagramBio(document, handle) : "";
  const xhsBio = platform === "xiaohongshu" ? firstText(document, [".user-desc", ".desc", '[class*="user-desc"]']) : "";
  const redditBio = platform === "reddit" ? firstText(document, ['shreddit-profile-bio', '[slot="profile-bio"]']) : "";

  const fbBio = platform === "facebook" ? facebookBio(document) : "";
  const threadsBioText =
    platform === "threads" && !metadataIsStale ? threadsBio(document) : "";
  const youtubeBioText = platform === "youtube" ? description.replace(/^[·•]\s*/, "") : "";
  const bioCandidates = [twitterBio, igBio, xhsBio, redditBio, fbBio, youtubeBioText];
  if (platform !== "instagram" && platform !== "youtube") bioCandidates.push(description);
  // A Threads bio may legitimately start with a digit once its stats prefix
  // is stripped, so accept the helper's output before the generic filter.
  const rawBio =
    (threadsBioText.length > 8 ? threadsBioText : "") ||
    bioCandidates
      .map((value) => normalizeWhitespace(value))
      .find((value) => value.length > 8 && !/^\d/.test(value));
  const bio = repairProfileBio(rawBio, platform);

  const bodyText = normalizeWhitespace(document.body?.innerText || "");
  const followers =
    (platform === "youtube" ? youtubeFollowerLabel(document) : null) ?? parseFollowerLabel(bodyText);

  const targetPicture = targetedProfilePicture(document, handle);
  const avatarCandidates =
    platform === "instagram" || platform === "threads"
      ? [
          targetPicture?.src,
          metadataIsStale ? "" : meta(document, "og:image"),
        ]
      : [
          targetPicture?.src,
          meta(document, "og:image"),
          document.querySelector<HTMLImageElement>("img[data-testid='UserAvatar-Container'] img")?.src,
          ...Array.from(document.querySelectorAll<HTMLImageElement>("header img, main img"))
            .filter((image) => {
              const src = image.currentSrc || image.src;
              return /profile|avatar|user|head/i.test(src) || (image.width >= 60 && image.width <= 400 && image.height >= 60);
            })
            .slice(0, 3)
            .map((image) => image.currentSrc || image.src),
          ...(platform === "facebook" ? facebookAvatars(document) : []),
        ];
  const avatar = avatarCandidates.map((value) => safeHttpUrl(value ?? "")).find(Boolean);

  const avatarAlt =
    targetPicture && targetPicture.src === avatar
      ? targetPicture.alt
      : Array.from(document.querySelectorAll<HTMLImageElement>("img")).find(
          (image) => (image.currentSrc || image.src) === avatar,
        )?.alt;

  const fbName = platform === "facebook" ? facebookName(document) : "";
  const titleName = nameFromTitle(title, handle);
  const titleIsHandle = !!titleName && bareHandle(titleName) === bareHandle(handle);
  const domName =
    (platform === "instagram" || platform === "threads") && (!titleName || titleIsHandle)
      ? profileNameFromDom(document, platform, handle)
      : "";
  const cleanedAlt = normalizeWhitespace(avatarAlt ?? "").replace(/^@+/, "");
  const avatarName =
    cleanedAlt && !isPlatformGeneratedAlt(cleanedAlt)
      ? cleanedAlt
          .replace(/\s*(?:['’]s)?\s*(?:profile|avatar)\s*(?:picture|photo|image)\b.*$/iu, "")
          .trim()
      : "";
  const parsedName =
    fbName || domName || titleName || avatarName || handle.replace(/^@+/, "");
  const name = parsedName.slice(0, 200);

  const context: PostContext = {
    surface: "profile",
    sourceName: name,
    sourceUrl: url,
    siteName,
  };

  return {
    platform,
    handle: handle.slice(0, 200),
    name,
    url,
    avatar: avatar?.slice(0, 2000),
    bio: bio?.slice(0, 600),
    followersLabel: followers?.label,
    followers: followers?.count,
    context,
    capturedAt: Date.now(),
  };
}

/**
 * Drop stored profile images that cannot belong to the profile: feed photos,
 * anonymous placeholders, site chrome, banners, or an image shared by two
 * records of the same platform (an SPA transition attached one profile's
 * photo to another). The profile stays; its initials are shown until the next
 * visit captures an image tied to that handle.
 */
export function repairProfileAvatar(
  profile: Pick<CapturedProfile, "platform" | "avatar">,
  sharedWithAnotherProfile = false,
): string | undefined {
  const avatar = safeHttpUrl(profile.avatar ?? "");
  if (!avatar || sharedWithAnotherProfile) return undefined;
  let url: URL;
  try {
    url = new URL(avatar);
  } catch {
    return undefined;
  }
  const path = url.pathname.toLowerCase();
  if (profile.platform === "facebook" && /\/v\/t1\.30497-1\//.test(path)) return undefined;
  if (profile.platform === "bluesky" && /\/img\/banner\//.test(path)) return undefined;
  if (profile.platform === "instagram" || profile.platform === "threads") {
    if (/\/rsrc\.php\//.test(path)) return undefined;
    if (/[?&]stp=[^&]*(?:e15|e35)_/i.test(avatar)) return undefined;
    // "anonymous_profile_pic", as carried in Meta's image cache key.
    if (avatar.includes("YW5vbnltb3VzX3Byb2ZpbGVfcGlj")) return undefined;
  }
  return avatar;
}

export function makeProfileId(platform: Platform, handle: string): string {
  return `${platform}:${normalizeForSearch(handle).replace(/\s+/g, "-")}`;
}

export type { CapturedProfile };
