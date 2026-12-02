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
const pinned = readme.match(/tabby-(?!1\.1\.1\b)\d+\.\d+\.\d+/g);
if (pinned) problems.push(`README.md pins a version (${[...new Set(pinned)].join(", ")}); point at install.sh instead`);

{ const { current, next } = renderedProduct(); if (current !== next) problems.push("PRODUCT.md feature-flags table is stale: run `bun run flags:docs`"); }

const transpiler = new Bun.Transpiler({ loader: "ts", minifyWhitespace: true });
const compile = (source: string): string | null => { try { return transpiler.transformSync(source); } catch { return null; } };
function tsCommentLines(source: string): number[] {
  const base = compile(source);
  const lines: number[] = [];
  const start = /\/\/|\/\*/g;
  for (let m = start.exec(source); m; m = start.exec(source)) {
    const close = m[0] === "//" ? source.indexOf("\n", m.index) : source.indexOf("*/", m.index + 2) + 2;
    const end = close < (m[0] === "//" ? 0 : 2) ? source.length : close;
    if (compile(source.slice(0, m.index) + source.slice(end)) !== base) continue;
    lines.push(source.slice(0, m.index).split("\n").length);
    start.lastIndex = end;
  }
  return lines;
}
const hashCommentLines = (file: string, source: string): number[] => source.split("\n").flatMap((line, i) =>
  (i === 0 && line.startsWith("#!")) || !(/^\s*#/.test(line) || (file.endsWith(".yml") && /\s#\s/.test(line))) ? [] : [i + 1]);
const commented: string[] = [];
for (const file of tracked) {
  const source = readFileSync(path.join(root, file), "utf8");
  const lines = /\.tsx?$/.test(file) ? tsCommentLines(source)
    : /\.(sh|ya?ml)$/.test(file) ? hashCommentLines(file, source)
    : file.endsWith(".json") ? (() => { try { JSON.parse(source); return []; } catch { return [1]; } })()
    : [];
  if (lines.length) commented.push(`${file}:${lines.join(",")}`);
}
if (commented.length) problems.push(`Comments in code (the repo has none; put the reason in a name, a test, or AGENTS.md/PRODUCT.md): ${commented.join(" ")}`);

if (problems.length) {
  console.error(`Repo check failed:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`Repo check passed (Tabby ${pkg.version}, ${tracked.length} files).`);
