// Write a .sha256 file next to every release zip in .output.
// Run after builds: `pnpm release:checksums`.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const outDir = path.join(process.cwd(), ".output");
const zips = (await readdir(outDir)).filter((name) => name.endsWith(".zip")).sort();
if (zips.length === 0) {
  console.error("No .zip files in .output — run pnpm zip / pnpm zip:firefox first.");
  process.exit(1);
}
for (const name of zips) {
  const file = path.join(outDir, name);
  const digest = createHash("sha256").update(await readFile(file)).digest("hex");
  await writeFile(`${file}.sha256`, `${digest}  ${name}\n`);
  console.log(`${digest}  ${name}`);
}
