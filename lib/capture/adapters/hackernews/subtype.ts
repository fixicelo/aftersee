import type { PostSubtype } from "../../../types";

/**
 * HN labels its special posts in the title ("Ask HN:", "Show HN:", ...) and
 * hosts job ads on /jobs. The title is kept verbatim; the classification is
 * stored separately so it can be filtered without parsing the text.
 */
function subtypeOf(title: string, href: string, jobRow = false): PostSubtype | undefined {
  const prefix = title.match(/^(Ask HN|Show HN|Launch HN|Poll|Tell HN)\s*:/i)?.[1].toLowerCase();
  if (prefix === "ask hn") return "ask";
  if (prefix === "show hn") return "show";
  if (prefix === "launch hn") return "launch";
  if (prefix === "poll") return "poll";
  if (prefix === "tell hn") return "tell";
  try {
    if (new URL(href).pathname === "/jobs") return "job";
  } catch {
    // An unusable URL means we cannot tell; leave the subtype unknown.
  }
  if (jobRow) return "job";
  return undefined;
}

export { subtypeOf };
