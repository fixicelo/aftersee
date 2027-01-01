import {
  authorIdFromHref,
  buildDraft,
  DEFAULT_STAT_RULES,
  findCardsByPermalinks,
  genericText,
  isPlausibleAuthor,
  parseCompactCount,
  pickPermalink,
  postedLabelFrom,
  sourceContext,
  statsFromVisible,
  usableAvatarUrl,
  type PlatformAdapter,
  type StatRule,
} from "../../adapter";
import { normalizeWhitespace, parseRelativeTime } from "../../../text";
import { parsePermalink } from "../../../canonical";
import { extractMediaScoped, firstPoster } from "../../../media";
import { parseFollowerLabel } from "../../../profiles";
import { safeHttpUrl } from "../../../url";
import { captureVideoFrame, storeSnapshotBlob } from "../../snapshot";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount, Surface } from "../../../types";
import {
  rememberFacebookOpenedFrom,
  takeFacebookOpenedFrom,
} from "../../facebook-navigation";
import { isInsideComment } from "./cards";

const FB_REACTION_SEED = '[aria-label="See who reacted to this"]';
const FB_COUNT_CELL = /^\d[\d.,]*\s*[KkMmBbWw千萬元万億亿]?$/;
// Per-reaction counts ride the same summary row as aria-labels: "Like: <positive>
// people". Keep the labels Facebook itself uses instead of folding them into
// a single "reactions" count (that would lose which reactions the post got).
const FB_REACTION_TYPE_LABEL =
  /^([^:：]{1,24})[:：]\s*(\d[\d.,]*\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?)(?:\s*(?:people|person|人|personas|personnes|personen|persone|名|명|человек|kişi|osob|mensen|personer))?$/i;
const FB_REACTION_SUMMARY = /^See who reacted to this$/i;

/** Facebook page names may be brand domains ("Example Brand"); a link-preview
 * host still never becomes a person on other platforms or multi-label hosts. */
function fbPlausibleAuthor(name: string): boolean {
  return isPlausibleAuthor(name, { allowStandaloneDomain: true });
}

const FB_TIME_LABEL =
  /^(?:\d+\s*(?:s|m|h|d|w|y|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|week|weeks|year|years)\.?(?:\s*ago)?|just now|yesterday|(?:a|an)\s+(?:second|minute|hour|day|week|month|year)\s+ago)$/i;
const FB_MONTH =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
const FB_MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const FB_MONTH_DAY =
  /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?(?:,?\s+(?:at\s+)?(\d{1,2}):(\d{2})\s*(am|pm)?)?$/i;

function fbVisibleReactionTotal(element: HTMLElement): number | undefined {
  for (const seed of Array.from(element.querySelectorAll<HTMLElement>(FB_REACTION_SEED))) {
    let node: HTMLElement | null = seed.parentElement;
    for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
      const cells = Array.from(node.children)
        .map((child) => normalizeWhitespace(child.textContent ?? ""))
        .filter((text) => text.length > 0);
      if (cells.length < 2 || cells.length > 5) continue;
      if (!cells.every((text) => FB_COUNT_CELL.test(text))) continue;
      const total = parseCompactCount(cells[0]);
      if (total !== undefined) return total;
    }
  }
  return undefined;
}

function fbReactionTypes(element: HTMLElement): ReactionCount[] | undefined {
  const byLabel = new Map<string, ReactionCount>();
  for (const seed of Array.from(element.querySelectorAll<HTMLElement>(FB_REACTION_SEED))) {
    // The per-type labels sit beside the summary (inside the toolbar row or a
    // popover); walk a few ancestors so both layouts are covered.
    let node: HTMLElement | null = seed.parentElement;
    for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
      for (const labelled of Array.from(node.querySelectorAll<HTMLElement>("[aria-label]"))) {
        const label = normalizeWhitespace(labelled.getAttribute("aria-label") ?? "");
        if (!label || FB_REACTION_SUMMARY.test(label)) continue;
        const match = FB_REACTION_TYPE_LABEL.exec(label);
        if (!match) continue;
        const name = normalizeWhitespace(match[1] ?? "");
        const count = parseCompactCount(match[2] ?? "");
        if (!name || count === undefined) continue;
        const key = name.toLowerCase();
        const known = byLabel.get(key);
        if (!known) byLabel.set(key, { label: name, count });
        else if (count > known.count) known.count = count;
      }
    }
  }
  if (byLabel.size === 0) return undefined;
  return [...byLabel.values()].sort((left, right) => right.count - left.count);
}

// "Example Org, view story" is the profile link in the card header, not a view
// count. The generic "view" rule reads the "01, view" part as a number.
// The shared vocabulary covers English, Chinese and Japanese only. Facebook
// localizes its stats row ("1,2 mil visualizaciones", "1 234 commentaires"),
// so add the common interface languages here. The labels are matched next to
// the numeric token by the shared countNear() scan.
const FB_STAT_EXTRA: Partial<Record<string, string>> = {
  reactions: "me gusta|reacciones|reações|réactions|reaktionen|reazioni|reaktioner|reakcje|reaksjoner|reaktiot|reakcie|reakcije|реакции|реакцій|tepkiler|beğeni",
  comments: "comentarios|comentários|commentaires|kommentare|commenti|kommentarer|kommentit|komentarze|komentáře|kommentteja|комментари(?:й|я|ев)|коментарі|yorumlar",
  shares: "(?:veces\\s+)?compartid[oa]s?|compartilhamentos?|partages?|geteilt|condivision[ei]|delningar|jaot|udziały|podzielono|deling|delingen|поширено|paylaşımlar",
  views: "visualizaciones|vistas|vues|visualizzazioni|visualizações|visualitzacions|aufrufe|wyświetlenia|weergaven|megtekintés|visninger|просмотры|перегляди|görüntülenme",
  reposts: "reposteos|republicaciones|republikações|republikationer|reposts",
};

const FB_STAT_RULES: StatRule[] = DEFAULT_STAT_RULES.map((rule) => {
  // Keep the "view story" guard from the original views rule (a profile link
  // named "Example Org, view story" must not become a view count).
  if (rule.field === "views") {
    return {
      ...rule,
      label: new RegExp(`(?:views?(?!\\s+story)|觀看|观看|播放|閲覧)|(?:${FB_STAT_EXTRA.views})`, "i"),
    };
  }
  const extra = FB_STAT_EXTRA[rule.field];
  if (!extra) return rule;
  return { ...rule, label: new RegExp(`(?:${rule.label.source})|(?:${extra})`, rule.label.flags) };
});

/**
 * The action-bar accessible name ends with the count ("…, 4,888 comments" /
 * "…, 27 réactions"). Read only its last numeric token: the localized verbs
 * and nouns around it are not evidence of which counter this is — the
 * data-ad-rendering-role slot is. The exact count can live only here while the
 * visible pill rounds it (4,888 → 4.9K).
 */
const FB_ARIA_COUNT_TOKEN = "(?:\\d[\\d.,]*\\s*(?:[KkMmBbWw]|千|萬|万|億|亿)?)";

function fbActionLabelCount(label: string): number | undefined {
  // No suffix letter may be borrowed from the start of the following word
  // ("3 wibbles" is 3, not 3 × W = 30,000).
  const tokens = label.match(new RegExp(`${FB_ARIA_COUNT_TOKEN}(?![\\p{L}\\p{N}])`, "gu"));
  if (!tokens || tokens.length === 0) return undefined;
  return parseCompactCount(normalizeWhitespace(tokens[tokens.length - 1] ?? ""));
}

const FB_ACTION_SLOTS = [
  ["like_button", "reactions"],
  ["comment_button", "comments"],
  ["share_button", "shares"],
] as const;

/**
 * Facebook marks the three counters with `data-ad-rendering-role` slots
 * (`like_button`, `comment_button`, `share_button`); each slot sits inside
 * its real `[role=button]` control. The slot names the field, so no localized
 * verb or noun has to be matched. Long author names do not affect this path:
 * the accessible name is read from the control directly.
 */
function fbStructuralActionCounts(element: HTMLElement): PostStats {
  const out: PostStats = {};
  for (const [slotName, field] of FB_ACTION_SLOTS) {
    for (const slot of Array.from(
      element.querySelectorAll<HTMLElement>(`[data-ad-rendering-role="${slotName}"]`),
    )) {
      if (isInsideComment(slot, element)) continue;
      const control = slot.closest<HTMLElement>('[role="button"]');
      if (!control || !element.contains(control)) continue;
      const label = normalizeWhitespace(control.getAttribute("aria-label") ?? "");
      // Live: the like button's accessible name is "React with Like to <name>"
      // (no count), so read its visible counter. Comments/shares carry the
      // exact count in the accessible name ("..., 4,888 comments").
      let count = field === "reactions" ? undefined : fbActionLabelCount(label);
      if (count === undefined) {
        const visible = normalizeWhitespace(control.textContent ?? "");
        if (FB_COUNT_CELL.test(visible)) count = parseCompactCount(visible);
      }
      if (count === undefined) {
        for (const candidate of Array.from(control.querySelectorAll<HTMLElement>("*"))) {
          const text = normalizeWhitespace(candidate.textContent ?? "");
          if (FB_COUNT_CELL.test(text)) {
            count = parseCompactCount(text);
            break;
          }
        }
      }
      if (count === undefined && field === "reactions") count = fbActionLabelCount(label);
      if (count === undefined) continue;
      out[field] = count;
      break;
    }
  }
  return out;
}

function fbStats(element: HTMLElement): PostStats | undefined {
  const stats = statsFromVisible(element, { rules: FB_STAT_RULES });
  const structural = fbStructuralActionCounts(element);
  const merged: PostStats = { ...(stats ?? {}) };
  // Structural evidence beats a misleading number in prose: a label saying
  // "999 comments" cannot override the comment_button slot's own count.
  if (structural.comments !== undefined) merged.comments = structural.comments;
  if (structural.shares !== undefined) merged.shares = structural.shares;
  if (structural.reactions !== undefined) merged.reactions = structural.reactions;
  const total = fbVisibleReactionTotal(element);
  const types = fbReactionTypes(element);
  // The summary cell and the per-reaction aria labels can disagree. On a video
  // card the summary read can land on the action-bar row (1) while the labels
  // say "Like 27" + "Love 3"; on a page post the labels can be rounded up
  // (1.2K) against a total of 1200. The aggregate must never be smaller than
  // the breakdown it is supposed to summarise.
  const typeSum = types ? types.reduce((sum, item) => sum + item.count, 0) : undefined;
  const baseReactions = total ?? merged.reactions;
  const reactions =
    baseReactions === undefined && typeSum === undefined
      ? undefined
      : Math.max(baseReactions ?? 0, typeSum ?? 0);
  if (reactions === undefined && !types) return Object.keys(merged).length > 0 ? merged : undefined;
  return {
    ...merged,
    ...(reactions === undefined ? {} : { reactions }),
    ...(types ? { reactionTypes: types } : {}),
  };
}


export { FB_REACTION_SEED, FB_COUNT_CELL, FB_REACTION_TYPE_LABEL, FB_REACTION_SUMMARY, fbPlausibleAuthor, FB_TIME_LABEL, FB_MONTH, FB_MONTH_NAMES, FB_MONTH_DAY, fbVisibleReactionTotal, fbReactionTypes, FB_STAT_EXTRA, FB_STAT_RULES, FB_ARIA_COUNT_TOKEN, fbActionLabelCount, fbStructuralActionCounts, fbStats };
