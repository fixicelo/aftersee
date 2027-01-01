import { xAdapter } from "@/lib/capture/adapters/x";
import { installXGraphqlReceiver } from "@/lib/capture/adapters/x/graphql";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.x,
  runAt: "document_idle",
  main(ctx) {
    const stopReceiver = installXGraphqlReceiver();
    ctx.onInvalidated(stopReceiver);
    startPlatform(xAdapter, ctx);
  },
});
