// Builds the loadable unpacked extension into dist/: TypeScript from src/ bundled per page,
// static files copied from public/, and the version stamped from package.json (the one place
// the version is written).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseFlags } from "../src/flags";

const root = path.resolve(import.meta.dir, "..");
export const defaultOutdir = path.join(root, "dist");
export const outdir = defaultOutdir;

export async function build({ outdir = defaultOutdir, flags = process.env.TABBY_FLAGS }: { outdir?: string; flags?: string } = {}): Promise<string> {
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
  rmSync(outdir, { recursive: true, force: true });
  mkdirSync(outdir, { recursive: true });
  cpSync(path.join(root, "public"), outdir, { recursive: true });

  const result = await Bun.build({
    entrypoints: ["service-worker", "popup", "dashboard"].map((name) => path.join(root, "src", `${name}.ts`)),
    outdir,
    target: "browser",
    format: "esm",
    splitting: false,
    // Unminified so stacks in tabby_errors.json point at readable code.
    minify: false,
    naming: "[name].js",
    // The code knows which version it is, so a page or worker can tell stale code apart (src/self-update.ts).
    // Feature flags for this build (src/flags.ts); TABBY_FLAGS="name=true,…" overrides the defaults.
    define: { TABBY_BUILD_VERSION: JSON.stringify(version), TABBY_BUILD_FLAGS: JSON.stringify(parseFlags(flags)) }
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error("Build failed");
  }

  const manifestPath = path.join(outdir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);

  for (const file of referencedFiles(manifest)) {
    if (!existsSync(path.join(outdir, file))) throw new Error(`manifest.json references ${file}, which the build did not produce`);
  }
  return version;
}

// Every file the manifest points at, so a rename never ships a broken extension.
export function referencedFiles(manifest: Record<string, any>): string[] {
  const files = new Set<string>();
  const icons = (o?: Record<string, string>) => Object.values(o || {}).forEach((f) => files.add(f));
  icons(manifest.icons);
  icons(manifest.action?.default_icon);
  if (manifest.background?.service_worker) files.add(manifest.background.service_worker);
  if (manifest.action?.default_popup) files.add(manifest.action.default_popup);
  if (manifest.options_page) files.add(manifest.options_page);
  return [...files];
}

if (import.meta.main) {
  // TABBY_OUTDIR builds elsewhere (tests build flag variants without touching dist/).
  const target = process.env.TABBY_OUTDIR ? path.resolve(process.env.TABBY_OUTDIR) : defaultOutdir;
  const version = await build({ outdir: target });
  console.log(`Built Tabby ${version} into ${path.relative(process.cwd(), target) || "."}/`);
}
