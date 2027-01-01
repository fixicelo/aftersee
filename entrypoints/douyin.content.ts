import { douyinAdapter } from "@/lib/capture/adapters/douyin";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.douyin,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(douyinAdapter, ctx);
  },
});
