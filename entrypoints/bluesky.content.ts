import { blueskyAdapter } from "@/lib/capture/adapters/bluesky";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.bluesky,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(blueskyAdapter, ctx);
  },
});
