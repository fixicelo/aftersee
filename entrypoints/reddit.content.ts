import { redditAdapter } from "@/lib/capture/adapters/reddit";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.reddit,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(redditAdapter, ctx);
  },
});
