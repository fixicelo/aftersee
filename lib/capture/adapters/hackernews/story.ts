import { pollOptionsOf } from "./poll";
import { toptextOf } from "./text";

/** The stored text is the readable post: title, optional body, optional poll choices. */
function storyText(row: HTMLElement, title: string): string {
  const parts = [title];
  const body = toptextOf(row);
  if (body) parts.push(body);
  const options = pollOptionsOf(row);
  if (options.length > 0) {
    const lines = options.map((option) => `- ${option.text}${option.points ? ` (${option.points})` : ""}`);
    parts.push(["Poll options:", ...lines].join("\n"));
  }
  return parts.join("\n\n");
}

export { storyText };
