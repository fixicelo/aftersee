import { parsePermalink, type Permalink } from "../../../canonical";

/**
 * Facebook's current feed cards no longer expose their post permalink as an
 * anchor. The rendered feed unit (Example News card, home feed, live <YYYY-MM-DD>)
 * only has the author page, story ring, hashtags and a signed relative
 * `?__cft__…` timestamp link. The post's real `permalink_url` and `post_id`
 * do still exist in memory: they sit in `memoizedProps` of the React fibers
 * rendered inside the card, but React's expando keys only live on the page's
 * main-world DOM nodes, so the isolated content script cannot read them.
 *
 * This module bridges that data in one direction:
 *  - the main-world entrypoint (`entrypoints/facebook-main.content.ts`) calls
 *    `installFacebookPermalinkBridge()`;
 *  - the isolated adapter dispatches a bubbling `CustomEvent` on a card that
 *    has no usable anchor permalink (`fbBridgePermalink`);
 *  - the main-world listener walks the fiber tree for that exact card, ranks
 *    the post-URL candidates (`resolveFiberPermalink`) and writes a small JSON
 *    payload `{permalink, postId?}` to a unique `data-aftersee-fb-*` attribute
 *    on the card;
 *  - the isolated adapter reads that attribute back, re-validating it with
 *    `parsePermalink` before trusting it.
 *
 * Everything is synchronous and same-task (the event dispatch is not async):
 * `element.setAttribute` in the main world is immediately visible in the
 * isolated world. No network, storage, navigation or visual DOM changes are
 * involved, and when the fiber is missing the adapter falls back to its
 * anchor-based logic.
 */

/** Unique attribute names owned by the bridge (only data attributes, never UI text). */
export const FB_BRIDGE_READY_ATTR = "data-aftersee-fb-bridge";
export const FB_BRIDGE_PERMALINK_ATTR = "data-aftersee-fb-permalink";
export const FB_BRIDGE_REQUEST_EVENT = "aftersee:facebook-permalink-request";

/** Minimal structural view of a React fiber node (only the fields we read). */
export interface FacebookFiberNode {
  tag?: number;
  stateNode?: unknown;
  return?: FacebookFiberNode | null;
  child?: FacebookFiberNode | null;
  sibling?: FacebookFiberNode | null;
  memoizedProps?: unknown;
}

export interface FacebookBridgeCandidate {
  /** Clean canonical permalink (`parsePermalink(...).canonicalUrl`). */
  url: string;
  count: number;
  first: number;
  kind: "photo" | "post" | "video" | "reel" | "story";
  postId?: string;
}

export interface FacebookBridgeResolution {
  permalink: string;
  postId?: string;
}

/**
 * Shape of a Facebook permalink candidate inside `memoizedProps` values.
 * Facebook also stores profile links, story-ring links, hashtags… those are
 * filtered out later by `parsePermalink` (which only accepts post-level URLs).
 */
const FB_PERMALINK_CANDIDATE_RE =
  /^(?:https?:\/\/(?:www\.|m\.|web\.)?facebook\.com)?\/(?:[^/]+\/(?:posts|videos|photos|permalink)\/|reel\/\d|watch\/?\?|share\/|photo(?:\.php|\/)|permalink\.php|story\.php|groups\/)/i;

const FB_URL_FIELDS = ["permalink_url", "wwwURL", "storyUrl", "permalinkUrl", "url"] as const;

/** `__reactContainer$…` expando → root fiber of the page. */
export function findReactContainerFiber(doc: Document): FacebookFiberNode | null {
  const candidates: Element[] = [];
  if (doc.documentElement) candidates.push(doc.documentElement);
  let nodes: NodeListOf<Element> | null = null;
  try {
    nodes = doc.querySelectorAll("*");
  } catch {
    nodes = null;
  }
  if (nodes) {
    for (const node of Array.from(nodes)) {
      if (node !== doc.documentElement) candidates.push(node);
    }
  }
  for (const node of candidates) {
    let names: string[];
    try {
      names = Object.getOwnPropertyNames(node);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.startsWith("__reactContainer$")) continue;
      let fiber: unknown;
      try {
        fiber = (node as unknown as Record<string, unknown>)[name];
      } catch {
        continue;
      }
      if (fiber && typeof fiber === "object") return fiber as FacebookFiberNode;
    }
  }
  return null;
}

/** DFS the fiber tree (child/sibling links) for the fiber hosting `element`. */
export function findFiberForElement(
  root: FacebookFiberNode,
  element: Element,
  maxNodes = 80_000,
): FacebookFiberNode | null {
  const stack: FacebookFiberNode[] = [root];
  let visited = 0;
  while (stack.length && visited < maxNodes) {
    const fiber = stack.pop();
    if (!fiber) continue;
    visited += 1;
    if (fiber.stateNode === element) return fiber;
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  return null;
}

function candidateFromUrl(
  raw: string,
  record?: Record<string, unknown>,
): {
  key: string;
  url: string;
  kind: "photo" | "post" | "video" | "reel" | "story";
  postId?: string;
} | null {
  const value = raw.trim();
  if (!value || !FB_PERMALINK_CANDIDATE_RE.test(value)) return null;
  let absolute: URL;
  try {
    absolute = new URL(value, "https://www.facebook.com");
  } catch {
    return null;
  }
  if (!/(?:^|\.)facebook\.com$/i.test(absolute.hostname)) return null;
  const permalink = parsePermalink(absolute.href, "facebook");
  if (!permalink) return null;
  let postId: string | undefined;
  if (record) {
    const rawId = record.post_id ?? record.postId ?? record.storyPostID;
    if (rawId !== undefined && rawId !== null && /^\d{5,25}$/.test(String(rawId).trim())) {
      postId = String(rawId).trim();
    }
  }
  const kind = permalink.kind;
  if (kind !== "photo" && kind !== "post" && kind !== "video" && kind !== "reel" && kind !== "story") {
    return null;
  }
  return { key: permalink.canonicalUrl, url: permalink.canonicalUrl, kind, postId };
}

/**
 * Collect every post-permalink candidate reachable from the card fiber's own
 * and descendant fibers' `memoizedProps`: the URL is repeated in the props
 * of several nested story components, so the
 * most frequent candidate is the card's own post (a shared post adds a rarer
 * inner-story permalink). Photo links are ranked below post-level links: a
 * photo URL is the fallback for photo-only posts, not the preferred identity
 * when a real `/posts/<id>`/`/reel/<id>` URL is in the same card.
 */
export function collectFiberPermalinkCandidates(
  fiber: FacebookFiberNode,
  maxNodes = 40_000,
): FacebookBridgeCandidate[] {
  const byKey = new Map<string, FacebookBridgeCandidate>();
  const stack: FacebookFiberNode[] = [fiber];
  let visited = 0;
  let firstSeen = 0;

  const add = (raw: string, record?: Record<string, unknown>) => {
    const found = candidateFromUrl(raw, record);
    if (!found) return;
    const existing = byKey.get(found.key);
    if (existing) {
      existing.count += 1;
      if (!existing.postId && found.postId) existing.postId = found.postId;
      return;
    }
    byKey.set(found.key, {
      url: found.url,
      count: 1,
      first: firstSeen,
      kind: found.kind,
      postId: found.postId,
    });
  };

  while (stack.length && visited < maxNodes) {
    const node = stack.pop();
    if (!node) continue;
    visited += 1;
    firstSeen = visited;
    const props = node.memoizedProps;
    if (props && typeof props === "object" && !("nodeType" in (props as object))) {
      let values: unknown[];
      try {
        values = Object.values(props as Record<string, unknown>);
      } catch {
        values = [];
      }
      for (const value of values) {
        if (typeof value === "string") {
          add(value);
          continue;
        }
        if (!value || typeof value !== "object" || Array.isArray(value) || "nodeType" in value) continue;
        let record: Record<string, unknown>;
        try {
          record = value as Record<string, unknown>;
        } catch {
          continue;
        }
        for (const field of FB_URL_FIELDS) {
          let raw: unknown;
          try {
            raw = record[field];
          } catch {
            continue;
          }
          if (typeof raw === "string") add(raw, record);
        }
      }
    }
    if (node.sibling) stack.push(node.sibling);
    if (node.child) stack.push(node.child);
  }

  return [...byKey.values()].sort(
    (a, b) =>
      Number(a.kind === "photo") - Number(b.kind === "photo") ||
      b.count - a.count ||
      a.first - b.first,
  );
}

/** The single best permalink for a card fiber, or null when nothing is found. */
export function resolveFiberPermalink(fiber: FacebookFiberNode): FacebookBridgeResolution | null {
  const best = collectFiberPermalinkCandidates(fiber)[0];
  if (!best) return null;
  return best.postId ? { permalink: best.url, postId: best.postId } : { permalink: best.url };
}

/* -------------------------------------------------------------------------- */
/* Main-world side: resolve on request, cache, rate-limit, write attribute.    */
/* -------------------------------------------------------------------------- */

const NEGATIVE_TTL_MS = 1_500;
const MIN_RESOLVE_INTERVAL_MS = 25;

interface BridgeCacheEntry {
  sig: string;
  at: number;
  value: FacebookBridgeResolution | null;
}

const bridgeCache = new WeakMap<Element, BridgeCacheEntry>();
let lastResolveAt = 0;

function elementSignature(element: Element): string {
  let text = "";
  try {
    text = element.textContent ?? "";
  } catch {
    text = "";
  }
  return `${text.length}:${text.slice(0, 80)}`;
}

function resolveOnRequest(doc: Document, element: Element): FacebookBridgeResolution | null {
  const sig = elementSignature(element);
  const cached = bridgeCache.get(element);
  const now = Date.now();
  if (cached && cached.sig === sig && (cached.value !== null || now - cached.at < NEGATIVE_TTL_MS)) {
    return cached.value;
  }
  // Throttle: a page mutation storm (or an engine that re-extracts every
  // frame) must not turn into a continuous fiber-tree scan. One scan costs a
  // few milliseconds; 25 ms minimum spacing is enough for every card that is
  // actually being extracted.
  if (now - lastResolveAt < MIN_RESOLVE_INTERVAL_MS) return cached?.value ?? null;
  lastResolveAt = now;

  let value: FacebookBridgeResolution | null = null;
  try {
    const root = findReactContainerFiber(doc);
    const fiber = root ? findFiberForElement(root, element) : null;
    if (fiber) value = resolveFiberPermalink(fiber);
  } catch {
    value = null;
  }
  bridgeCache.set(element, { sig, at: now, value });
  return value;
}

function applyBridgePayload(element: Element, value: FacebookBridgeResolution | null): void {
  if (value) {
    const raw = JSON.stringify(value);
    if (element.getAttribute(FB_BRIDGE_PERMALINK_ATTR) !== raw) {
      element.setAttribute(FB_BRIDGE_PERMALINK_ATTR, raw);
    }
    return;
  }
  if (element.hasAttribute(FB_BRIDGE_PERMALINK_ATTR)) element.removeAttribute(FB_BRIDGE_PERMALINK_ATTR);
}

function handleBridgeRequest(doc: Document, event: Event): void {
  const target = event.target as Element | null;
  if (!target || typeof target.getAttribute !== "function") return;
  if (!target.isConnected) return;
  const value = resolveOnRequest(doc, target);
  applyBridgePayload(target, value);
}

/**
 * Install the main-world listener. Idempotent. Returns an uninstall function
 * (used by tests; the content script simply keeps the listener for the page's
 * lifetime).
 */
export function installFacebookPermalinkBridge(doc: Document = document): () => void {
  if (doc.documentElement?.getAttribute(FB_BRIDGE_READY_ATTR) === "1") return () => {};
  const markReady = () => {
    try {
      doc.documentElement?.setAttribute(FB_BRIDGE_READY_ATTR, "1");
    } catch {
      /* documentElement not available yet */
    }
  };
  markReady();
  if (!doc.documentElement) {
    doc.addEventListener("DOMContentLoaded", markReady, { once: true });
  }
  const handler = (event: Event) => {
    try {
      handleBridgeRequest(doc, event);
    } catch {
      /* the bridge must never break the page */
    }
  };
  doc.addEventListener(FB_BRIDGE_REQUEST_EVENT, handler, true);
  return () => {
    doc.removeEventListener(FB_BRIDGE_REQUEST_EVENT, handler, true);
    try {
      doc.documentElement?.removeAttribute(FB_BRIDGE_READY_ATTR);
    } catch {
      /* ignore */
    }
  };
}

/* -------------------------------------------------------------------------- */
/* Isolated-world side: ask the main world, read + validate the payload.       */
/* -------------------------------------------------------------------------- */

/**
 * Return the card's canonical permalink recovered from React props by the
 * main-world bridge, or null when the bridge is not installed / has no
 * answer (callers keep their existing DOM-based logic in that case).
 */
export function fbBridgePermalink(element: HTMLElement): Permalink | null {
  const doc = element.ownerDocument;
  if (!doc?.documentElement?.hasAttribute(FB_BRIDGE_READY_ATTR)) return null;
  try {
    element.dispatchEvent(
      new CustomEvent(FB_BRIDGE_REQUEST_EVENT, { bubbles: true, composed: false }),
    );
  } catch {
    /* dispatch unavailable (very old environment) → no bridge data */
  }
  const raw = element.getAttribute(FB_BRIDGE_PERMALINK_ATTR);
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const record = data as { permalink?: unknown };
  if (typeof record.permalink !== "string") return null;
  return parsePermalink(record.permalink, "facebook");
}
