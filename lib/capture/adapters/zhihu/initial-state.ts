import { normalizeWhitespace } from "../../../text";
import type { Author, MediaRef, PostDraft, PostStats, ReactionCount } from "../../../types";
import { composeText } from "./detail";

type JsonRecord = Record<string, unknown>;

export interface ZhihuInitialEntities {
  answers: JsonRecord;
  articles: JsonRecord;
  zvideos: JsonRecord;
  questions: JsonRecord;
  users: JsonRecord;
}

function asRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function asDictionary(value: unknown): JsonRecord {
  return asRecord(value) ?? {};
}

/**
 * Zhihu's initial HTML carries the server-rendered `#js-initialData` JSON.
 * Only the entity dictionaries are returned; everything here is optional
 * because anonymous, login-wall and older pages may omit any one of them.
 */
export function readZhihuInitialEntities(doc: Document): ZhihuInitialEntities | null {
  const script = doc.getElementById("js-initialData");
  if (!script || script.tagName !== "SCRIPT" || !script.textContent) return null;
  try {
    const raw = asRecord(JSON.parse(script.textContent));
    const initialState = asRecord(raw?.initialState);
    const entities = asRecord(initialState?.entities);
    if (!entities) return null;
    return {
      answers: asDictionary(entities.answers),
      articles: asDictionary(entities.articles),
      zvideos: asDictionary(entities.zvideos),
      questions: asDictionary(entities.questions),
      users: asDictionary(entities.users),
    };
  } catch {
    return null;
  }
}

function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

/** Zhihu entity timestamps are seconds since the epoch. */
function secondsToMilliseconds(value: unknown): number | undefined {
  const seconds = typeof value === "number" ? value : NaN;
  // 2000-01-01 through 2100-01-01: a plausible publication timestamp.
  if (!Number.isFinite(seconds) || seconds < 946_684_800 || seconds > 4_102_444_800) return undefined;
  return Math.trunc(seconds * 1000);
}

function cleanHtmlText(doc: Document, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const parsed = new DOMParser().parseFromString(value, "text/html");
    for (const node of Array.from(parsed.querySelectorAll("script, style, noscript, template"))) {
      node.remove();
    }
    for (const node of Array.from(parsed.querySelectorAll("br"))) node.replaceWith("\n");
    for (const node of Array.from(parsed.querySelectorAll("p, div, li, blockquote, pre, h1, h2, h3, h4, h5, h6"))) {
      node.append("\n");
    }
    return normalizeWhitespace(parsed.body?.textContent ?? "");
  } catch {
    return normalizeWhitespace(value.replace(/<[^>]*>/g, " "));
  }
}

/** Whitespace is presentation; completeness is compared on the actual glyphs. */
function compact(value: string): string {
  return normalizeWhitespace(value).replace(/\s+/g, "");
}

/**
 * Use the embedded body only when the rendered copy is empty or provably a
 * clipped prefix of it. A visibly translated or otherwise complete DOM copy is
 * never replaced just because the state record is longer.
 */
function completeStructuredText(current: string, structured: string): string | null {
  const full = normalizeWhitespace(structured);
  if (!full) return null;
  const visible = compact(current);
  const next = compact(full);
  if (!visible) return full;
  if (next === visible) return null;
  if (next.startsWith(visible)) return full;
  // Rendered excerpts often append an ellipsis after cutting a sentence.
  // Only treat it as a clipping marker when the state continues that exact
  // visible prefix; a translated/rewritten DOM body still matches neither.
  const clipped = visible.replace(/(?:…|\.{3})+$/, "");
  return clipped && clipped !== visible && next.startsWith(clipped) ? full : null;
}

function userRecord(
  entities: ZhihuInitialEntities,
  value: unknown,
): JsonRecord | null {
  if (typeof value === "string") {
    const direct = asRecord(entities.users[value]);
    if (direct) return direct;
    for (const candidate of Object.values(entities.users)) {
      const user = asRecord(candidate);
      if (!user) continue;
      if (user.urlToken === value || user.id === value) return user;
    }
    return null;
  }
  return asRecord(value);
}

/**
 * Enrich only the author fields the entity actually names. A missing field
 * keeps the DOM value; a named structured value wins over its rendered
 * counterpart (including rounded follower counts and missing handles).
 */
function mergeAuthor(author: Author, entities: ZhihuInitialEntities, value: unknown): void {
  const source = userRecord(entities, value);
  if (!source) return;
  const name = typeof source.name === "string" ? normalizeWhitespace(source.name) : "";
  if (name) author.name = name;
  const token =
    typeof source.urlToken === "string" && source.urlToken.trim()
      ? source.urlToken.trim()
      : typeof source.url_token === "string" && source.url_token.trim()
        ? source.url_token.trim()
        : "";
  if (token) {
    author.handle = token;
    author.id = token;
    author.url = `https://www.zhihu.com/people/${encodeURIComponent(token)}`;
  } else if (typeof source.id === "string" && source.id.trim()) {
    author.id = source.id.trim();
  }
  const avatar = source.avatarUrl ?? source.avatar;
  if (typeof avatar === "string" && /^https?:\/\//i.test(avatar)) author.avatar = avatar;
  const followers = nonNegativeInteger(source.followerCount);
  if (followers !== undefined) author.followers = followers;
}

function setReactionType(types: ReactionCount[] | undefined, label: string, count: number): ReactionCount[] | undefined {
  if (count === 0 && !types?.some((entry) => entry.label === label)) return types;
  const next = [...(types ?? [])];
  const index = next.findIndex((entry) => entry.label === label);
  if (index >= 0) next[index] = { ...next[index]!, count };
  else next.push({ label, count });
  return next.sort((left, right) => right.count - left.count);
}

/**
 * Replace rendered approximations with the entity's own exact counters. The
 * mapping is limited to field names observed in Zhihu's answer/article/zvideo
 * state; unrelated keys are deliberately ignored.
 */
function mergeStats(draft: PostDraft, record: JsonRecord): void {
  const stats: PostStats = { ...(draft.stats ?? {}) };
  let changed = false;
  const count = (key: string): number | undefined => nonNegativeInteger(record[key]);
  const apply = (field: "reactions" | "comments" | "shares" | "collects" | "views", key: string) => {
    const value = count(key);
    if (value === undefined) return;
    stats[field] = value;
    changed = true;
  };
  apply("reactions", "voteupCount");
  apply("comments", "commentCount");
  apply("shares", "shareCount");
  apply("collects", "favlistsCount");
  apply("views", "playCount");

  const like = count("likedCount");
  const upvote = count("voteupCount");
  const thanks = count("thanksCount");
  let types = stats.reactionTypes;
  if (upvote !== undefined) types = setReactionType(types, "赞同", upvote);
  if (like !== undefined) types = setReactionType(types, "喜欢", like);
  if (thanks !== undefined) types = setReactionType(types, "感谢", thanks);
  if (types) {
    stats.reactionTypes = types.filter((entry, index, all) => entry.count > 0 || all.findIndex((other) => other.label === entry.label) === index);
    changed = true;
  }
  if (changed) draft.stats = stats;
}

function mergeTime(draft: PostDraft, record: JsonRecord, keys: string[]): void {
  for (const key of keys) {
    const postedAt = secondsToMilliseconds(record[key]);
    if (postedAt !== undefined) {
      draft.postedAt = postedAt;
      return;
    }
  }
}

function mergeStructuredText(draft: PostDraft, element: HTMLElement, structured: string): void {
  const complete = completeStructuredText(draft.text, structured);
  if (complete) draft.text = complete;
}

/** Answer detail or an answer card on a question page; exact answer id only. */
function enrichAnswer(
  draft: PostDraft,
  record: JsonRecord,
  entities: ZhihuInitialEntities,
  element: HTMLElement,
): void {
  mergeAuthor(draft.author, entities, record.author ?? record.authorInfo);
  const rawQuestion = record.question;
  const inlineQuestion = asRecord(rawQuestion);
  const questionKey =
    typeof rawQuestion === "string"
      ? rawQuestion
      : inlineQuestion?.id !== undefined
        ? String(inlineQuestion.id)
        : "";
  const question = inlineQuestion ?? asRecord(entities.questions[questionKey]);
  const title = normalizeWhitespace(typeof question?.title === "string" ? question.title : "");
  const body = cleanHtmlText(element.ownerDocument, record.content);
  if (body) {
    const structured = composeText(title, body, draft.author.name, element);
    mergeStructuredText(draft, element, structured);
  }
  mergeStats(draft, record);
  mergeTime(draft, record, ["createdTime", "created", "createdAt", "publishTime"]);
}

function enrichArticle(
  draft: PostDraft,
  record: JsonRecord,
  entities: ZhihuInitialEntities,
  element: HTMLElement,
): void {
  mergeAuthor(draft.author, entities, record.author ?? record.authorInfo);
  const title = normalizeWhitespace(typeof record.title === "string" ? record.title : "");
  const body = cleanHtmlText(element.ownerDocument, record.content);
  if (body) {
    const structured = composeText(title, body, draft.author.name, element);
    mergeStructuredText(draft, element, structured);
  }
  mergeStats(draft, record);
  mergeTime(draft, record, ["created", "createdTime", "publishTime", "publishedAt"]);
}

function enrichZvideo(
  draft: PostDraft,
  record: JsonRecord,
  entities: ZhihuInitialEntities,
  element: HTMLElement,
): void {
  mergeAuthor(draft.author, entities, record.author ?? record.authorInfo);
  const title = normalizeWhitespace(typeof record.title === "string" ? record.title : "");
  const body = normalizeWhitespace(
    typeof record.description === "string" && record.description.trim()
      ? record.description
      : typeof record.excerpt === "string"
        ? record.excerpt
        : "",
  );
  if (body) {
    const structured = composeText(title, body, draft.author.name, element);
    mergeStructuredText(draft, element, structured);
  }
  mergeStats(draft, record);
  mergeTime(draft, record, ["publishedAt", "published", "createdTime", "created"]);
  const video = asRecord(record.video);
  const duration = video?.duration;
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
    draft.durationSec = Math.round(duration);
  }
  // The state cover is a post asset, never the author's avatar. Only fill an
  // empty media list; rendered DOM media keeps its existing evidence/kind.
  if (draft.media.length === 0 && typeof record.imageUrl === "string" && /^https?:\/\//i.test(record.imageUrl)) {
    const cover: MediaRef = { url: record.imageUrl, kind: "poster" };
    draft.media = [cover];
  }
}

/**
 * Apply page-state evidence to a draft already built from rendered DOM.
 * Identity is checked by the caller's canonical draft id; records for another
 * answer/article/video are never considered, even when only one exists.
 */
export function applyZhihuInitialState(element: HTMLElement, draft: PostDraft): PostDraft {
  const entities = readZhihuInitialEntities(element.ownerDocument);
  if (!entities) return draft;
  const id = draft.externalId;
  const answer = asRecord(entities.answers[id]);
  if (answer && draft.kind === "post") {
    enrichAnswer(draft, answer, entities, element);
    return draft;
  }
  const article = asRecord(entities.articles[id]);
  if (article && draft.kind === "article") {
    enrichArticle(draft, article, entities, element);
    return draft;
  }
  const zvideo = asRecord(entities.zvideos[id]);
  if (zvideo && draft.kind === "video") {
    enrichZvideo(draft, zvideo, entities, element);
  }
  return draft;
}
