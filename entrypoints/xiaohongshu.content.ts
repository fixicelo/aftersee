import { xiaohongshuAdapter } from "@/lib/capture/adapters/xiaohongshu";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.xiaohongshu,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(xiaohongshuAdapter, ctx);
  },
});
