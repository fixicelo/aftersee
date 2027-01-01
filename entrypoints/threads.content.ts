import { threadsAdapter } from "@/lib/capture/adapters/threads";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.threads,
  runAt: "document_idle",
  main(ctx) {
    startPlatform(threadsAdapter, ctx);
  },
});
