import type { Platform, PostContext } from "./types";
import { getLocale, translate, type MessageKey } from "./i18n-core";

export interface PlatformMeta {
  label: string;
  short: string;
  /** Brand-ish tint used for small chips. Aftersee's own palette stays neutral. */
  tint: string;
  /** Host suffixes this platform owns. */
  hosts: string[];
  /** Feed auto-capture adapters exist for these platforms. */
  autoCapture: boolean;
  /** Manual "save this page" is the intended capture path. */
  manualCapture: boolean;
}

export const AUTO_PLATFORMS = [
  "facebook",
  "instagram",
  "threads",
  "x",
  "xiaohongshu",
  "reddit",
  "hackernews",
  "substack",
  "bluesky",
  "youtube",
  "weibo",
  "zhihu",
  "douyin",
] as const;
export type AutoPlatform = (typeof AUTO_PLATFORMS)[number];

export const PLATFORMS: Record<Platform, PlatformMeta> = {
  facebook: {
    label: "Facebook",
    short: "FB",
    tint: "#2f6fed",
    hosts: ["facebook.com"],
    autoCapture: true,
    manualCapture: true,
  },
  instagram: {
    label: "Instagram",
    short: "IG",
    tint: "#c13584",
    hosts: ["instagram.com"],
    autoCapture: true,
    manualCapture: true,
  },
  threads: {
    label: "Threads",
    short: "TH",
    tint: "#111111",
    hosts: ["threads.net", "threads.com"],
    autoCapture: true,
    manualCapture: true,
  },
  x: {
    label: "X",
    short: "X",
    tint: "#0f1419",
    hosts: ["x.com", "twitter.com"],
    autoCapture: true,
    manualCapture: true,
  },
  xiaohongshu: {
    label: "小紅書",
    short: "XHS",
    tint: "#ff2442",
    hosts: ["xiaohongshu.com", "xhslink.com", "rednote.com"],
    autoCapture: true,
    manualCapture: true,
  },
  reddit: {
    label: "Reddit",
    short: "RD",
    tint: "#ff4500",
    hosts: ["reddit.com", "redd.it"],
    autoCapture: true,
    manualCapture: true,
  },
  hackernews: {
    label: "Hacker News",
    short: "HN",
    tint: "#ff6600",
    hosts: ["news.ycombinator.com", "ycombinator.com"],
    autoCapture: true,
    manualCapture: true,
  },
  substack: {
    label: "Substack",
    short: "SUB",
    tint: "#ff6719",
    hosts: ["substack.com"],
    autoCapture: true,
    manualCapture: true,
  },
  bluesky: {
    label: "Bluesky",
    short: "BSKY",
    tint: "#0a7aff",
    hosts: ["bsky.app"],
    autoCapture: true,
    manualCapture: true,
  },
  youtube: {
    label: "YouTube",
    short: "YT",
    tint: "#ff0033",
    hosts: ["youtube.com", "youtu.be"],
    autoCapture: true,
    manualCapture: true,
  },
  weibo: {
    label: "微博",
    short: "WB",
    tint: "#e6162d",
    hosts: ["weibo.com", "weibo.cn"],
    autoCapture: true,
    manualCapture: true,
  },
  zhihu: {
    label: "知乎",
    short: "ZH",
    tint: "#0066ff",
    hosts: ["zhihu.com"],
    autoCapture: true,
    manualCapture: true,
  },
  douyin: {
    label: "抖音",
    short: "DY",
    tint: "#161823",
    hosts: ["douyin.com"],
    autoCapture: true,
    manualCapture: true,
  },
  web: {
    label: "Web",
    short: "WEB",
    tint: "#6b7280",
    hosts: [],
    autoCapture: false,
    manualCapture: true,
  },
};

export const PLATFORM_LIST = Object.keys(PLATFORMS) as Platform[];

export function platformFromHost(host: string): Platform {
  const normalized = host.toLowerCase().replace(/^www\./, "");
  for (const platform of PLATFORM_LIST) {
    for (const suffix of PLATFORMS[platform].hosts) {
      if (normalized === suffix || normalized.endsWith(`.${suffix}`)) return platform;
    }
  }
  return "web";
}

export function platformForUrl(raw: string): Platform {
  try {
    return platformFromHost(new URL(raw).hostname);
  } catch {
    return "web";
  }
}

const PLATFORM_LABEL_KEYS: Record<Platform, MessageKey> = {
  facebook: "platform.facebook",
  instagram: "platform.instagram",
  threads: "platform.threads",
  x: "platform.x",
  xiaohongshu: "platform.xiaohongshu",
  reddit: "platform.reddit",
  hackernews: "platform.hackernews",
  substack: "platform.substack",
  bluesky: "platform.bluesky",
  youtube: "platform.youtube",
  weibo: "platform.weibo",
  zhihu: "platform.zhihu",
  douyin: "platform.douyin",
  web: "platform.web",
};

/**
 * Display label in the live locale. Manual saves of unknown sites say "Web",
 * but the hostname is shown next to it so a Reddit or 小紅書 save still reads
 * correctly. Read the locale at call time so open pages retranslate too.
 */
export function platformLabel(platform: Platform, context?: PostContext): string {
  if (platform === "web") return context?.siteName || translate(getLocale(), "platform.web");
  // A record can carry a platform we no longer know (an old export, a hand-edited
  // import, a quote whose platform was lost). One unknown string must not be able
  // to take the whole library down, so fall back to the generic label.
  return translate(getLocale(), PLATFORM_LABEL_KEYS[platform] ?? "platform.web");
}

type Rgb = [number, number, number];

function parseHex(tint: string): Rgb | null {
  const hex = tint.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
  return [0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255) as Rgb;
}

function linearChannel(value: number): number {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance for a #rrggbb colour. Exported for contrast checks. */
export function relativeLuminance(tint: string): number {
  const rgb = parseHex(tint);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map(linearChannel) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Text colour for a solid platform-tinted block. Picking whichever of white or
 * the near-black ink contrasts more keeps the trail readable across all brand
 * colours without hand-maintaining a separate table.
 */
export function readableInk(tint: string): "#ffffff" | "#111111" {
  return contrastRatio("#ffffff", tint) >= contrastRatio("#111111", tint) ? "#ffffff" : "#111111";
}

export function platformShort(platform: Platform, context?: PostContext): string {
  if (platform === "web") {
    // "en.wikipedia.org" or "Wikipedia" → "WIKI"; a bare host → "WEB".
    const site = (context?.siteName || "").replace(/^www\./i, "");
    const parts = site.split(".").filter(Boolean);
    const base = parts.length >= 2 ? parts[parts.length - 2]! : parts[0] || "";
    return (base || PLATFORMS.web.short).slice(0, 4).toUpperCase();
  }
  return (PLATFORMS[platform] ?? PLATFORMS.web).short;
}
