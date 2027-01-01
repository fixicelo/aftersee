import { substackAdapter } from "@/lib/capture/adapters/substack";
import { isSubstackContentScriptPage } from "@/lib/capture/adapters/substack/pages/common";
import { FEED_MATCH_PATTERNS } from "@/lib/capture/feed-hosts";
import { startPlatform } from "@/lib/capture/start";

export default defineContentScript({
  matches: FEED_MATCH_PATTERNS.substack,
  runAt: "document_idle",
  main(ctx) {
    // The broad /p/ match also lands on zhihu.com/.../p/<id> and
    // instagram.com/p/<code>; those sites have their own capture runtime.
    if (!isSubstackContentScriptPage(document, location.hostname)) return;
    startPlatform(substackAdapter, ctx);
  },
});
