import { $ } from "bun";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { build } from "./build";

const root = path.resolve(import.meta.dir, "..");
const releaseDir = path.resolve(root, process.env.TABBY_RELEASE_DIR || "release");

export async function packageRelease(): Promise<{ version: string; zip: string; source: string; extracted: string }> {
  rmSync(releaseDir, { recursive: true, force: true });
  const outdir = path.join(releaseDir, "dist");
  const version = await build({ outdir });
  const name = `tabby-${version}`;
  const staging = path.join(releaseDir, "staging");
  mkdirSync(staging, { recursive: true });
  cpSync(outdir, path.join(staging, name), { recursive: true });

  const zip = path.join(releaseDir, `${name}.zip`);
  await $`zip -qrX ${zip} ${name}`.cwd(staging);
  const source = path.join(releaseDir, `tabby-source-${version}.zip`);
  await $`git archive --format=zip --prefix=tabby-source-${version}/ -o ${source} HEAD`.cwd(root);
  rmSync(staging, { recursive: true, force: true });
  rmSync(outdir, { recursive: true, force: true });

  const extractedRoot = path.join(releaseDir, "extracted");
  mkdirSync(extractedRoot, { recursive: true });
  await $`unzip -q ${zip} -d ${extractedRoot}`;
  const extracted = path.join(extractedRoot, name);
  const manifestPath = path.join(extracted, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`${name}.zip has no ${name}/manifest.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name: string; version: string };
  if (manifest.name !== "Tabby" || manifest.version !== version) throw new Error(`Packaged manifest is ${manifest.name} ${manifest.version}, expected Tabby ${version}`);
  return { version, zip, source, extracted };
}

if (import.meta.main) {
  const { version, zip, source, extracted } = await packageRelease();
  const rel = (p: string) => path.relative(process.cwd(), p);
  console.log(`Packaged Tabby ${version}:\n  ${rel(zip)}\n  ${rel(source)}\n  ${rel(extracted)}/`);
  if (process.argv.includes("--test")) {
    const run = Bun.spawnSync(["bunx", "playwright", "test"], { cwd: root, stdio: ["inherit", "inherit", "inherit"], env: { ...process.env, TABBY_EXTENSION_PATH: extracted } });
    process.exit(run.exitCode ?? 1);
  }
}
