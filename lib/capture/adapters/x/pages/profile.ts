import { extractXCard } from "./card";
import { xProfileHandle } from "./path";
import type { XPage } from "./types";

/**
 * x.profile — a user's profile timeline: /<handle>, plus its /with_replies,
 * /media and /reposts tabs. Reserved product routes are not profiles.
 */
export const xProfilePage: XPage = {
  id: "x.profile",
  type: "profile",
  surface: "profile",
  matches: (url) => xProfileHandle(url) !== null,
  extract: extractProfileCard,
};

export function extractProfileCard(element: HTMLElement) {
  return extractXCard(element, { surface: "profile" });
}
