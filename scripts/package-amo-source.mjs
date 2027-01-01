// Build the source archive that accompanies the Firefox package.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const name = `aftersee-${version}-source`;
const staging = path.join(root, ".output", name);
const archive = path.join(root, ".output", `${name}.zip`);

export const SOURCE_PATHS = [
  ".editorconfig",
  ".github",
  "LICENSE",
  "README.md",
  "CHANGELOG.md",
  "PRIVACY.md",
  "assets",
  "entrypoints",
  "lib",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "public",
  "scripts",
  "tsconfig.json",
  "wxt.config.ts",
];

const missing = SOURCE_PATHS.filter((relative) => !existsSync(path.join(root, relative)));
if (missing.length > 0) {
  console.error(`Cannot package the AMO source archive. Missing: ${missing.join(", ")}`);
  process.exit(1);
}

await rm(staging, { recursive: true, force: true });
await rm(archive, { force: true });
await rm(`${archive}.sha256`, { force: true });
await mkdir(staging, { recursive: true });
const osJunk = new Set([".DS_Store", "Thumbs.db"]);
for (const relative of SOURCE_PATHS) {
  await cp(path.join(root, relative), path.join(staging, relative), {
    recursive: true,
    filter: (source) => !osJunk.has(path.basename(source)),
  });
}
// An AMO reviewer should not have to hunt for the build instructions.
const buildReadme = [
  `# Aftersee ${version} source for AMO review`,
  "",
  "This archive contains the source that produces the submitted Firefox add-on.",
  "See README.md for an overview of the project.",
  "",
  "Quick rebuild (Node 20+ and pnpm):",
  "",
  "```sh",
  "pnpm install --frozen-lockfile",
  "pnpm build:firefox",
  "# result: .output/firefox-mv3/ (load manifest.json to test the add-on)",
  "```",
  "",
].join("\n");
await writeFile(path.join(staging, "AMO-SOURCE-README.md"), buildReadme);

execFileSync("zip", ["-q", "-r", "-X", archive, "."], { cwd: staging, stdio: "inherit" });

const entries = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
const forbidden = entries.filter((entry) =>
  /^(?:node_modules|\.output|\.wxt|\.git|docs|store)(?:\/|$)/.test(entry),
);
if (forbidden.length > 0) {
  console.error(`Refusing to ship a source archive with private/build paths: ${forbidden.slice(0, 5).join(", ")}`);
  process.exit(1);
}
for (const required of [
  "AMO-SOURCE-README.md",
  "CHANGELOG.md",
  "PRIVACY.md",
  "package.json",
  "wxt.config.ts",
]) {
  if (!entries.includes(required)) {
    console.error(`Source archive is missing ${required}`);
    process.exit(1);
  }
}

const digest = createHash("sha256").update(await readFile(archive)).digest("hex");
await writeFile(`${archive}.sha256`, `${digest}  ${path.basename(archive)}\n`);
console.log(path.relative(root, archive));
console.log(`${entries.length} files · sha256 ${digest}`);
