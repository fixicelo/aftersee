import { youtubeAdapter } from "@/lib/capture/adapters/youtube";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.youtube,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(youtubeAdapter, ctx);
  },
});
