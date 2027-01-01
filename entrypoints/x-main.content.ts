import { installXGraphqlBridge } from "@/lib/capture/adapters/x/graphql-bridge";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";

/**
 * Runs before X's application bundle so the fetch observer is in place before
 * the first timeline request. It reads only tweet-bearing GraphQL responses
 * and passes normalized, bounded post records to the isolated adapter via
 * window.postMessage. It does not modify the page, network response, storage,
 * or visible DOM.
 */
export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.x,
  runAt: "document_start",
  world: "MAIN",
  main() {
    installXGraphqlBridge();
  },
});
