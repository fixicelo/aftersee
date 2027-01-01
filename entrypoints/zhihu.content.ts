import { zhihuAdapter } from "@/lib/capture/adapters/zhihu";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.zhihu,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(zhihuAdapter, ctx);
  },
});
