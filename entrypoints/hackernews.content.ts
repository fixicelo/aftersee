import { hackernewsAdapter } from "@/lib/capture/adapters/hackernews";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.hackernews,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(hackernewsAdapter, ctx);
  },
});
