import { weiboAdapter } from "@/lib/capture/adapters/weibo";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.weibo,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(weiboAdapter, ctx);
  },
});
