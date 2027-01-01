import type { Surface } from "../../../types";

function surfaceOf(href: string): Surface {
  let path = "/";
  try {
    path = new URL(href).pathname;
  } catch {
    path = "/";
  }
  if (path === "/item") return "post";
  if (path === "/user") return "profile";
  return "home";
}

export { surfaceOf };
