import { extractXCard } from "./card";
import { conversationFocalHandle, conversationStatusId } from "../stats";
import type { XPage } from "./types";

/**
 * x.post — an opened status view: /<handle>/status/<id>, including its
 * /photo/N and /video/N overlays. Only this page knows the opened post id,
 * so only this page marks the replies below it as conversation replies.
 */
export const xPostPage: XPage = {
  id: "x.post",
  type: "post",
  surface: "post",
  matches: (url) => /\/status\/\d+/.test(url.pathname),
  extract: extractPostCard,
};

export function extractPostCard(element: HTMLElement) {
  // Returns null on status sub-lists such as /quotes or /likes: those are
  // lists, not the opened conversation (conversationStatusId enforces it).
  const id = conversationStatusId();
  return extractXCard(element, {
    surface: "post",
    conversation: id ? { id, handle: conversationFocalHandle(id) } : null,
  });
}
