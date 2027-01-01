import { normalizeWhitespace } from "../../../text";

/**
 * Chrome's innerText turns a text node's hard newlines into spaces and only
 * keeps line breaks introduced by block boundaries: <p> makes a blank line,
 * <br> a single newline. Where innerText falls back to textContent (no breaks
 * at all), walk the nodes explicitly to reproduce what a reader actually sees.
 */
const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "PRE",
  "BLOCKQUOTE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "SECTION",
  "TABLE",
  "TR",
]);

function renderedNodeText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").replace(/\s+/g, " ");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const element = node as HTMLElement;
  const tag = element.tagName;
  if (tag === "SCRIPT" || tag === "STYLE") return "";
  if (tag === "BR") return "\n";
  let inner = "";
  for (const child of Array.from(element.childNodes)) inner += renderedNodeText(child);
  return BLOCK_TAGS.has(tag) ? `\n\n${inner}\n\n` : inner;
}

function renderedText(root: Element): string {
  let out = "";
  for (const child of Array.from(root.childNodes)) out += renderedNodeText(child);
  const lines = out
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n");
  return normalizeWhitespace(lines);
}

/** Ask HN / Launch HN self text lives in the submission's fatitem table. */
function toptextOf(row: HTMLElement): string {
  const scope = row.closest<HTMLElement>("table.fatitem");
  const top = scope?.querySelector<HTMLElement>("div.toptext");
  return top ? renderedText(top) : "";
}

/**
 * Language the card or page declares: HN sets `lang="en"` on `<html>` (or on
 * an enclosing element when the page is served in another language).
 */
function declaredLang(element: Element): string | undefined {
  const host = element.closest("[lang]") ?? element.ownerDocument?.documentElement;
  const raw = host?.getAttribute("lang") ?? "";
  const tag = raw.trim().replace(/_/g, "-");
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : undefined;
}

export { declaredLang, renderedText, toptextOf };
