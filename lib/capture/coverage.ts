import type { PostDraft } from "../types";
import { fieldsFromDraft, type CaptureFields } from "./health";

/**
 * A read-only report of what every matched card could give us on the page
 * that is open right now. It never needs a URL list: the adapter's own
 * findItems() decides what is a card, and this walks the result in DOM order.
 *
 * The existing CaptureSelfTest only describes the first extractable draft.
 * That is enough to tell a user "capture works" but not enough to notice
 * that, for example, three of six cards have a link and the rest silently
 * fall back to a derived id. This report makes that distribution visible.
 */
export const FIELD_COVERAGE_MAX_ITEMS = 64;

/** Always present in the map, even when no draft exposed the field. */
const CORE_FIELDS = [
  "author",
  "text",
  "media",
  "url",
  "shareUrl",
  "quoted",
  "stats",
  "postedAt",
  "postedLabel",
  "outboundUrl",
  "description",
  "durationSec",
  "subtype",
  "linkPreview",
  "topics",
] as const;

export interface CoverageCandidate {
  /** Zero-based DOM order from adapter.findItems(). */
  index: number;
  inViewport: boolean;
  draft: PostDraft | null;
  /** Extraction threw for this card (otherwise absent). */
  error?: string;
}

export interface CaptureCoverageRow {
  index: number;
  inViewport: boolean;
  status: "extracted" | "empty" | "error";
  externalId?: string;
  kind?: string;
  idQuality?: string;
  /** Same booleans the one-card self-test shows. */
  fields: CaptureFields | null;
  error?: string;
}

export interface CaptureCoverage {
  /** All matched items reported by the adapter, before any cap. */
  total: number;
  /** Cards that were actually inspected (≤ FIELD_COVERAGE_MAX_ITEMS). */
  inspected: number;
  extracted: number;
  empty: number;
  failed: number;
  /** Matched items beyond the inspection cap. */
  truncated: number;
  /** How many extracted drafts had a non-empty value for each field. */
  fields: Record<string, number>;
  rows: CaptureCoverageRow[];
}

/** A value counts as readable only when there is something meaningful in it. */
export function hasCoverageValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some(hasCoverageValue);
  }
  return true;
}

export function coverageFromCandidates(
  total: number,
  candidates: readonly CoverageCandidate[],
): CaptureCoverage {
  const fields: Record<string, number> = Object.fromEntries(CORE_FIELDS.map((key) => [key, 0]));
  let extracted = 0;
  let empty = 0;
  let failed = 0;
  const rows: CaptureCoverageRow[] = [];

  for (const candidate of candidates) {
    if (!candidate.draft) {
      if (candidate.error) failed += 1;
      else empty += 1;
      rows.push({
        index: candidate.index,
        inViewport: candidate.inViewport,
        status: candidate.error ? "error" : "empty",
        fields: null,
        ...(candidate.error ? { error: candidate.error } : {}),
      });
      continue;
    }

    const draft = candidate.draft;
    extracted += 1;
    for (const [key, value] of Object.entries(draft)) {
      if (!(key in fields)) fields[key] = 0;
      if (hasCoverageValue(value)) fields[key] = (fields[key] ?? 0) + 1;
    }
    rows.push({
      index: candidate.index,
      inViewport: candidate.inViewport,
      status: "extracted",
      externalId: draft.externalId,
      kind: draft.kind,
      idQuality: draft.idQuality,
      fields: fieldsFromDraft(draft),
    });
  }

  return {
    total,
    inspected: candidates.length,
    extracted,
    empty,
    failed,
    truncated: Math.max(0, total - candidates.length),
    fields,
    rows,
  };
}
