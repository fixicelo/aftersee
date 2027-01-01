/** URL policy shared by capture, storage, import and rendering. */

export function safeHttpUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Images may remain data: URLs only in local demo/QA archives; production
 * capture rejects them. SVG in an <img> cannot execute script.
 */
export function safeImageSrc(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  if (/^data:image\/(png|jpeg|webp|gif|svg\+xml);/i.test(value)) return value;
  return safeHttpUrl(value);
}

/**
 * Delete selected query parameters without touching URLSearchParams iterators.
 *
 * Firefox content scripts see page objects through Xray vision. There, the
 * iterator returned by `searchParams.keys()` is not iterable (`[...keys()]`
 * throws), while `forEach` delivers keys as plain strings and works correctly.
 */
export function removeSearchParams(url: URL, shouldRemove: (key: string) => boolean): void {
  const keys: string[] = [];
  url.searchParams.forEach((_value, key) => keys.push(key));
  for (const key of keys) {
    if (shouldRemove(key)) url.searchParams.delete(key);
  }
}
