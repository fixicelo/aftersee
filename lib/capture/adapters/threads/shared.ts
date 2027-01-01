const ITEM_SELECTOR = 'article, div[data-pressable-container="true"]';
const TOPIC_ANCHOR = 'a[href*="serp_type=tags"], a[href*="tag_id="]';
/** Handle of an author anchor whose href points at a Threads profile. */
function profileHandleOf(anchor: HTMLAnchorElement): string | undefined {
  try {
    const path = new URL(anchor.getAttribute("href") ?? "", "https://www.threads.com").pathname;
    const match = path.match(/^\/@([^/]+)\/?$/);
    return match ? decodeURIComponent(match[1]).toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}
function notNested(items: HTMLElement[]): HTMLElement[] {
  return items.filter((item) => !item.parentElement?.closest(ITEM_SELECTOR));
}
/** BCP-47-ish tag from a DOM `lang` attribute, mirroring validate's normalizer. */
function cleanLangTag(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const tag = raw.trim().replace(/_/g, "-");
  return tag.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
}
function isHiddenCount(node: Element, root: HTMLElement): boolean {
  for (let current: Element | null = node; current && current !== root; current = current.parentElement) {
    if (current.getAttribute("aria-hidden") === "true" || current.hasAttribute("hidden")) return true;
    const style = (current as HTMLElement).style;
    if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) return true;
  }
  return false;
}

export { ITEM_SELECTOR, TOPIC_ANCHOR, profileHandleOf, notNested, cleanLangTag, isHiddenCount };
