import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { iconSvg } from "./icon-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "public", "icon");
const sizes = [16, 32, 48, 96, 128];

await mkdir(outDir, { recursive: true });

for (const size of sizes) {
  const png = await sharp(Buffer.from(iconSvg(512)))
    .resize(size, size, { fit: "cover" })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const file = join(outDir, `${size}.png`);
  await writeFile(file, png);
  console.log(`icon ${size}x${size} -> public/icon/${size}.png`);
}

// A store/marketing copy of the icon, useful for the README and listings.
await writeFile(
  join(root, "public", "icon", "512.png"),
  await sharp(Buffer.from(iconSvg(512))).png().toBuffer(),
);
console.log("icon 512x512 -> public/icon/512.png");
