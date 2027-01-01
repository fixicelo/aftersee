import {
  buildDraft,
  DEFAULT_STAT_RULES,
  excludeMedia,
  makeQuoted,
  mediaScoped,
  parseCompactCount,
  pickPermalink,
  safeHttpUrl,
  sourceContext,
  statsFromVisible,
  type PlatformAdapter,
  type StatField,
  type StatRule,
} from "../../adapter";
import { parsePermalink, type Permalink } from "../../../canonical";
import { extractMedia } from "../../../media";
import { removeSearchParams } from "../../../url";
import type { Author, MediaRef, PostDraft, PostStats, QuotedRef, Surface } from "../../../types";
import { ITEM_SELECTOR, attr, labelText } from "./shared";

/**
 * `created-timestamp` is a machine ISO string. It is the numeric timestamp's
 * source, never a display label: the drawer formats postedAt itself. Keeping
 * the raw ISO in postedLabel made Reddit records render
 * "<Mon D, YYYY>, 10:37 (<ISO timestamp>)".
 */
function createdDate(created: string): { postedAt: number | null; postedLabel: string | null } {
  const at = created ? Date.parse(created) : Number.NaN;
  return Number.isFinite(at) && at > 0
    ? { postedAt: at, postedLabel: null }
    : { postedAt: null, postedLabel: null };
}

const EDITED_ATTRS = ["edited", "edited-timestamp", "edited-at", "editedAt", "editedTimestamp"];
// The machine signals (`edited`, `edited-timestamp`, …) are language-neutral.
// Only surfaces with no attribute need the visible word; Reddit localizes it,
// so match the edit word in the interface languages instead of English alone.
const EDITED_WORDS_LATIN = [
  "edited",
  "bearbeitet",
  "editado",
  "editada",
  "modifié",
  "modifiée",
  "modificato",
  "modificata",
  "modificado",
  "modificada",
  "bewerkt",
  "gewijzigd",
  "edytowano",
  "zmieniono",
  "düzenlendi",
  "değiştirildi",
  "изменено",
  "отредактировано",
].join("|");
// CJK/Korean edit markers are not space-delimited, so they carry no
// letter-boundary requirement ("2時間前に編集済み" has hiragana before the word).
const EDITED_WORDS_CJK = "編集済み|編集されました|수정됨|已編輯|已编辑|已修改|編輯過|编辑过";
const EDITED_ANY = new RegExp(
  `(?:(?<![\\p{L}])(?:${EDITED_WORDS_LATIN})(?![\\p{L}])|(?:${EDITED_WORDS_CJK}))`,
  "iu",
);
const EDITED_ANCHORED = new RegExp(
  `^(?:[·•|/\\-—–]\\s*)?(?:(?<![\\p{L}])(?:${EDITED_WORDS_LATIN})(?![\\p{L}])|(?:${EDITED_WORDS_CJK}))`,
  "iu",
);

/**
 * Reddit exposes an edit state differently across surfaces: some cards put a
 * timestamp-ish attribute on <shreddit-post>, others render a short
 * "Edited 2h ago" label beside the age. Read only metadata, never the title or
 * body (a post *about* edits is not an edited post), and never let a nested
 * crosspost's label mark the outer card.
 */
function editedOf(element: HTMLElement): boolean {
  for (const name of EDITED_ATTRS) {
    const raw = attr(element, name);
    if (raw && !/^(?:false|no|0)$/i.test(raw)) return true;
  }
  const excluded = '[slot="title"], [slot="text-body"], .md, h1, h2, h3, h4, h5, h6';
  const nodes = Array.from(
    element.querySelectorAll<HTMLElement>(
      'span, p, time, faceplate-timeago, [aria-label], [title], [data-testid*="edited" i], [class*="edited" i]',
    ),
  );
  for (const node of nodes) {
    const owner = node.closest(ITEM_SELECTOR);
    if (owner && owner !== element) continue;
    if (node.closest(excluded)) continue;
    const aria = labelText(node.getAttribute("aria-label"));
    const title = labelText(node.getAttribute("title"));
    if (EDITED_ANY.test(aria) || EDITED_ANY.test(title)) return true;
    const text = labelText(node.textContent);
    if (!text || text.length > 80) continue;
    const marked = node.matches('time, faceplate-timeago, [data-testid*="edited" i], [class*="edited" i]');
    if (
      marked
        ? EDITED_ANY.test(text)
        : EDITED_ANCHORED.test(text) || (EDITED_ANY.test(text) && /\d/.test(text))
    ) {
      return true;
    }
  }
  return false;
}

function searchPostedAt(element: HTMLElement): number | null {
  const node = element.querySelector<HTMLElement>("faceplate-timeago[ts], time[datetime]");
  const raw = node?.getAttribute("ts") ?? node?.getAttribute("datetime") ?? "";
  const at = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(at) && at > 0 ? at : null;
}

export { createdDate, EDITED_ATTRS, EDITED_WORDS_LATIN, EDITED_WORDS_CJK, EDITED_ANY, EDITED_ANCHORED, editedOf, searchPostedAt };
