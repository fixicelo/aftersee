import { installFacebookPermalinkBridge } from "@/lib/capture/adapters/facebook/permalink-bridge";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";

/**
 * Facebook runs a small main-world helper: the post permalink of a current-year feed
 * card only exists in React fiber props, which the isolated content script
 * cannot read. `installFacebookPermalinkBridge` listens for the isolated
 * adapter's data-only request event and writes the resolved permalink onto a
 * `data-aftersee-fb-permalink` attribute (see permalink-bridge.ts).
 *
 * It runs at document_start so the listener exists before the feed renders;
 * it does not touch the network, storage or the visible DOM.
 */
export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.facebook,
  runAt: "document_start",
  world: "MAIN",
  main() {
    installFacebookPermalinkBridge();
  },
});
