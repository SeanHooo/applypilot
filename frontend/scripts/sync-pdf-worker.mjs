/**
 * Copy the pdf.js worker into public/ so it is served from our own origin.
 * Runs on install, before dev, and before build.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";

const candidates = [
  "node_modules/pdfjs-dist/build/pdf.worker.min.mjs",
  "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",
];
const source = candidates.find((path) => existsSync(path));

if (!source) {
  console.error(
    "pdf.worker.min.mjs not found. Run `pnpm install` in frontend/ first.",
  );
  process.exit(1);
}

mkdirSync("public", { recursive: true });
copyFileSync(source, "public/pdf.worker.min.mjs");
console.log("synced public/pdf.worker.min.mjs");
