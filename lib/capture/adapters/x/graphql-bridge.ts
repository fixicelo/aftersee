import {
  isXTweetGraphqlUrl,
  parseXGraphqlResponseText,
  X_GRAPHQL_CHANNEL,
  X_GRAPHQL_MAX_POSTS,
  X_GRAPHQL_MAX_RESPONSE_CHARS,
  X_GRAPHQL_VERSION,
  type XGraphqlMessage,
  type XGraphqlPost,
  type XGraphqlRecordsMessage,
  type XGraphqlRequestMessage,
} from "./graphql";

/**
 * MAIN-world half of the X structured-data bridge.
 *
 * X fetches its timelines with `window.fetch`. At document_start we observe
 * only tweet-bearing GraphQL requests, read a clone of each successful
 * response, normalize it to the small record shape, and post that record to
 * the isolated adapter in the same window. The page's own response is returned
 * untouched and never waits for JSON parsing. Only a bounded in-memory cache
 * exists; headers, cookies, query variables and raw responses are discarded.
 */

const cleanups = new WeakMap<Window, () => void>();

type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  const candidate = input as unknown as { url?: unknown };
  return typeof candidate.url === "string" ? candidate.url : "";
}

export function installXGraphqlBridge(win: Window = window): () => void {
  const existing = cleanups.get(win);
  if (existing) return existing;

  const cache = new Map<string, XGraphqlPost>();
  const remember = (records: XGraphqlPost[]): void => {
    for (const record of records) {
      cache.delete(record.id);
      cache.set(record.id, record);
    }
    while (cache.size > X_GRAPHQL_MAX_POSTS) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };
  const send = (message: XGraphqlMessage): void => {
    try {
      win.postMessage(message, "*");
    } catch {
      // The page may be tearing down; observation must never break it.
    }
  };
  const publish = (records: XGraphqlPost[]): void => {
    if (records.length === 0) return;
    remember(records);
    const message: XGraphqlRecordsMessage = {
      channel: X_GRAPHQL_CHANNEL,
      version: X_GRAPHQL_VERSION,
      kind: "records",
      records,
    };
    send(message);
  };

  let originalFetch: typeof win.fetch | undefined;
  let wrappedFetch: typeof win.fetch | undefined;
  if (typeof win.fetch === "function") {
    const nativeFetch = win.fetch;
    originalFetch = nativeFetch;
    wrappedFetch = function (
      this: unknown,
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const pending = nativeFetch.call(win, input, init);
      if (!isXTweetGraphqlUrl(requestUrl(input))) return pending;
      void pending
        .then(async (response) => {
          // Reading the clone is strictly observational. Only successful,
          // bounded JSON responses are parsed; errors/redirects fail silently.
          if (!response.ok) return;
          const clone = response.clone();
          const raw = await clone.text();
          if (raw.length > X_GRAPHQL_MAX_RESPONSE_CHARS) return;
          publish(parseXGraphqlResponseText(raw));
        })
        .catch(() => {
          // A clone body can be cancelled by navigation or a streaming abort.
        });
      return pending;
    } as typeof win.fetch;
    try {
      win.fetch = wrappedFetch;
    } catch {
      wrappedFetch = undefined;
    }
  }

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== win) return;
    const data = event.data as Partial<XGraphqlRequestMessage> | null;
    if (
      !data ||
      data.channel !== X_GRAPHQL_CHANNEL ||
      data.version !== X_GRAPHQL_VERSION ||
      data.kind !== "request"
    ) {
      return;
    }
    const snapshot: XGraphqlRecordsMessage = {
      channel: X_GRAPHQL_CHANNEL,
      version: X_GRAPHQL_VERSION,
      kind: "records",
      records: [...cache.values()],
    };
    send(snapshot);
  };
  win.addEventListener("message", onMessage);

  const cleanup = (): void => {
    cleanups.delete(win);
    win.removeEventListener("message", onMessage);
    if (wrappedFetch && originalFetch && win.fetch === wrappedFetch) {
      win.fetch = originalFetch;
    }
    cache.clear();
  };
  cleanups.set(win, cleanup);
  return cleanup;
}
