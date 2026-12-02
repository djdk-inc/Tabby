// Repo rules that a test cannot express, checked in CI:
//  - TypeScript only: no hand-written .js/.mjs/.cjs anywhere in the repo (dist/ is build output).
//  - The PRODUCT.md feature-flags table matches src/flags.ts.
//  - The version is written once, in package.json; the build stamps it into the manifest.
//  - README install steps never pin a version (install.sh always fetches the right one).
import { readFileSync } from "node:fs";
import path from "node:path";
import { $ } from "bun";
import { renderedProduct } from "./flags-docs";

const root = path.resolve(import.meta.dir, "..");
const problems: string[] = [];

const tracked = (await $`git ls-files --cached --others --exclude-standard`.cwd(root).text()).split("\n").filter(Boolean);
const js = tracked.filter((f) => /\.(m|c)?jsx?$/.test(f));
if (js.length) problems.push(`JavaScript files (write TypeScript instead): ${js.join(", ")}`);

const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version?: string };
if (!/^\d+\.\d+\.\d+$/.test(pkg.version || "")) problems.push(`package.json version "${pkg.version}" is not MAJOR.MINOR.PATCH`);
const manifest = JSON.parse(readFileSync(path.join(root, "public/manifest.json"), "utf8")) as { version?: string };
if (manifest.version) problems.push("public/manifest.json has a version; it belongs only in package.json (the build adds it)");

const readme = readFileSync(path.join(root, "README.md"), "utf8");
// tabby-1.1.1 is the historical install folder name, not a version pin.
const pinned = readme.match(/tabby-(?!1\.1\.1\b)\d+\.\d+\.\d+/g);
if (pinned) problems.push(`README.md pins a version (${[...new Set(pinned)].join(", ")}); point at install.sh instead`);

{ const { current, next } = renderedProduct(); if (current !== next) problems.push("PRODUCT.md feature-flags table is stale: run `bun run flags:docs`"); }

if (problems.length) {
  console.error(`Repo check failed:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`Repo check passed (Tabby ${pkg.version}, ${tracked.length} files).`);
