import { normalizeAuthorKey } from "./author";
import { dayKey, dayLabel, postSeenAt, type DayGroup, type SortKey } from "./search";
import type { CapturedPost, CapturedProfile, Platform } from "./types";

/**
 * A timeline entry is either something we kept (a post) or somewhere we
 * looked (an author-profile visit). They share one date rail, but not one
 * data model: visits never enter collections, selection or export.
 */
export type TimelineItem =
  | { kind: "post"; at: number; post: CapturedPost }
  | { kind: "visit"; at: number; profile: CapturedProfile };

export interface TimelineGroup {
  day: string;
  label: string;
  timestamp: number;
  items: TimelineItem[];
}

export interface VisitFilterOptions {
  platforms: Platform[];
  authors: string[];
  since?: number | null;
  until?: number | null;
}

/**
 * Profile visits have their own filter vocabulary: they have a platform,
 * an author and a time, but no post kind, media, tag or saved state.
 */
export function filterVisitProfiles(
  profiles: readonly CapturedProfile[],
  options: VisitFilterOptions,
): CapturedProfile[] {
  const { platforms, authors, since = null, until = null } = options;
  return profiles.filter((profile) => {
    if (platforms.length > 0 && !platforms.includes(profile.platform)) return false;
    if (authors.length > 0) {
      const key = normalizeAuthorKey(profile);
      if (!authors.includes(key)) return false;
    }
    if (since !== null && profile.lastSeenAt < since) return false;
    if (until !== null && profile.lastSeenAt > until) return false;
    return true;
  });
}

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function itemAuthor(item: TimelineItem): string {
  return item.kind === "post" ? item.post.author.name : item.profile.name;
}

function compareItems(a: TimelineItem, b: TimelineItem, sort: SortKey): number {
  const postFirst = (a.kind === "post" ? 0 : 1) - (b.kind === "post" ? 0 : 1);
  // Search results arrive in score order. Keep that order among posts and
  // only place visits chronologically around them.
  if (sort === "relevance" && a.kind === "post" && b.kind === "post") return 0;
  if (sort === "oldest") return a.at - b.at || postFirst;
  if (sort === "author") {
    return itemAuthor(a).localeCompare(itemAuthor(b)) || b.at - a.at || postFirst;
  }
  return b.at - a.at || postFirst;
}

/**
 * Fold author-profile visits into the same day groups as posts. A profile
 * has only one lastSeenAt (no per-visit history), so it contributes at most
 * one row — the day it was last open. The caller's day-group order is kept
 * (including repeated days after author grouping); visits join the first
 * matching day group. Existing day labels are kept as-is; a day that exists
 * only because of a visit gets the normal day label.
 */
export function mergeTimeline(
  dayGroups: readonly DayGroup[],
  profiles: readonly CapturedProfile[],
  sort: SortKey,
  now = Date.now(),
): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  const firstByDay = new Map<string, TimelineGroup>();
  for (const group of dayGroups) {
    const mergedGroup: TimelineGroup = {
      day: group.day,
      label: group.label,
      timestamp: group.timestamp,
      items: group.posts.map((post) => ({
        kind: "post",
        at: sort === "seen" ? postSeenAt(post) : post.capturedAt,
        post,
      })),
    };
    groups.push(mergedGroup);
    if (!firstByDay.has(group.day)) firstByDay.set(group.day, mergedGroup);
  }

  const visitOnlyGroups: TimelineGroup[] = [];
  for (const profile of profiles) {
    const at = profile.lastSeenAt;
    if (!Number.isFinite(at)) continue;
    const key = dayKey(at);
    let group = firstByDay.get(key);
    if (!group) {
      group = {
        day: key,
        label: dayLabel(at, now),
        timestamp: startOfDay(at),
        items: [],
      };
      firstByDay.set(key, group);
      visitOnlyGroups.push(group);
    }
    group.items.push({ kind: "visit", at, profile });
  }

  // A visit-only day has no post ordering constraint, so slot it into the
  // date order of the surrounding day groups.
  for (const visitGroup of visitOnlyGroups) {
    const index =
      sort === "oldest"
        ? groups.findIndex((group) => group.timestamp > visitGroup.timestamp)
        : groups.findIndex((group) => group.timestamp < visitGroup.timestamp);
    if (index === -1) groups.push(visitGroup);
    else groups.splice(index, 0, visitGroup);
  }

  for (const group of groups) group.items.sort((a, b) => compareItems(a, b, sort));
  return groups;
}

/** The visible slice in the same order the timeline renders it. */
export function takeTimelineGroups(
  groups: readonly TimelineGroup[],
  visibleCount: number,
): Array<{ group: TimelineGroup; items: TimelineItem[] }> {
  let remaining = visibleCount;
  const visible: Array<{ group: TimelineGroup; items: TimelineItem[] }> = [];
  for (const group of groups) {
    if (remaining <= 0) break;
    const items = group.items.slice(0, remaining);
    if (items.length === 0) continue;
    visible.push({ group, items });
    remaining -= items.length;
  }
  return visible;
}

/** Posts in the rendered slice, in order — the keyboard focus order. */
export function visibleTimelinePosts(
  groups: readonly TimelineGroup[],
  visibleCount: number,
): CapturedPost[] {
  const posts: CapturedPost[] = [];
  for (const { items } of takeTimelineGroups(groups, visibleCount)) {
    for (const item of items) if (item.kind === "post") posts.push(item.post);
  }
  return posts;
}
