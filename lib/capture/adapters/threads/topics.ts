import { normalizeWhitespace } from "../../../text";
import { TOPIC_ANCHOR } from "./shared";

/**
 * Topic labels ("Game Dev", "AI Threads"...) are anchors inside the post header
 * whose own `span[dir=auto]` would otherwise be collected as a body line. They
 * are metadata, not the author's words, so drop the exact anchor label.
 */
function topicLabels(element: HTMLElement, quote?: HTMLElement | null): string[] {
  const labels: string[] = [];
  for (const anchor of Array.from(element.querySelectorAll<HTMLAnchorElement>(TOPIC_ANCHOR))) {
    if (quote?.contains(anchor)) continue;
    const raw = anchor.getAttribute("href") ?? "";
    if (!/[?&](?:serp_type=tags|tag_id=)/.test(raw)) continue;
    const text = normalizeWhitespace(anchor.innerText || anchor.textContent || "");
    if (!text || text.length > 60) continue;
    labels.push(text);
  }
  return labels;
}

const MAX_TOPICS = 20;
const MAX_TOPIC_LENGTH = 64;

/**
 * Topic tags for the post itself (v7.1 `PostDraft.topics`). Threads renders
 * them as search anchors (`/search?q=...&serp_type=tags&tag_id=...`) whose
 * label would otherwise be read as a body line. Trim, dedupe case-insensitively
 * and cap the schema's 20 topics.
 */
function topicsOf(element: HTMLElement, quote?: HTMLElement | null): string[] | undefined {
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const text of topicLabels(element, quote)) {
    const label = normalizeWhitespace(text);
    if (!label || label.length > MAX_TOPIC_LENGTH) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    topics.push(label);
    if (topics.length >= MAX_TOPICS) break;
  }
  return topics.length > 0 ? topics : undefined;
}

export { topicLabels, MAX_TOPICS, MAX_TOPIC_LENGTH, topicsOf };
