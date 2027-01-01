import { instagramAdapter } from "@/lib/capture/adapters/instagram";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.instagram,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(instagramAdapter, ctx);
  },
});
