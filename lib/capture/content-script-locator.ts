import { MatchPattern } from "wxt/utils/match-patterns";

export interface ContentScriptManifestEntry {
  matches?: string[];
  exclude_matches?: string[];
  js?: string[];
}

interface CompiledGroup {
  include: MatchPattern[];
  exclude: MatchPattern[];
  files: string[];
}

export interface ContentScriptLocator {
  /** The manifest-declared content-script files for a URL, or [] if none match. */
  filesFor(url: string): string[];
}

function compile(patterns: readonly string[] | undefined): MatchPattern[] {
  const compiled: MatchPattern[] = [];
  for (const pattern of patterns ?? []) {
    try {
      compiled.push(new MatchPattern(pattern));
    } catch {
      // A malformed entry can never match anything. Ignoring it keeps one bad
      // row from disabling auto-attach for every other feed.
    }
  }
  return compiled;
}

/**
 * Resolve a supported URL to the same files Chrome injects from
 * `manifest.content_scripts`. This uses the manifest as the source of truth
 * instead of a second hand-maintained host map.
 */
export function createContentScriptLocator(
  entries: readonly ContentScriptManifestEntry[],
): ContentScriptLocator {
  const groups: CompiledGroup[] = entries
    .map((entry) => ({
      include: compile(entry.matches),
      exclude: compile(entry.exclude_matches),
      files: entry.js ?? [],
    }))
    .filter((group) => group.include.length > 0 && group.files.length > 0);

  return {
    filesFor(url: string): string[] {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return [];
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return [];
      for (const group of groups) {
        // Pass a string: MatchPattern's URL-object branch checks `instanceof
        // Location`, and a Chrome service worker has no global `Location`.
        if (!group.include.some((pattern) => pattern.includes(parsed.href))) continue;
        if (group.exclude.some((pattern) => pattern.includes(parsed.href))) continue;
        return [...group.files];
      }
      return [];
    },
  };
}
