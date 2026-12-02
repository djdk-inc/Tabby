import { $ } from "bun";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const installer = path.resolve(import.meta.dir, "../../install.sh");
let home: string;
beforeEach(() => { home = mkdtempSync(path.join(tmpdir(), "tabby home ")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function makeZip(version: string, files: Record<string, string>, name = "Tabby"): Promise<string> {
  const stage = mkdtempSync(path.join(tmpdir(), "tabby-zip-"));
  const folder = path.join(stage, `tabby-${version}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ manifest_version: 3, name, version }, null, 2));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), body);
  }
  const zip = path.join(stage, `tabby-${version}.zip`);
  await $`zip -qr ${zip} tabby-${version}`.cwd(stage);
  return zip;
}
async function install(env: Record<string, string>) {
  const result = await $`sh ${installer}`.env({ PATH: process.env.PATH!, HOME: home, TMPDIR: tmpdir(), ...env }).nothrow().quiet();
  return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
}
const listFiles = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();
const versionIn = (dir: string) => JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")).version;

test("first install puts the extension in ~/Tabby and explains the one-time Chrome step", async () => {
  const r = await install({ TABBY_ZIP: await makeZip("1.0.0", { "service-worker.js": "a", "icons/i.png": "p" }) });
  expect(r.code).toBe(0);
  const dir = path.join(home, "Tabby");
  expect(listFiles(dir)).toEqual(["icons/i.png", "manifest.json", "service-worker.js"]);
  expect(r.out).toContain("Load unpacked");
  expect(r.out).toContain(dir);
});

test("an update replaces the folder's contents in place, drops removed files, and leaves no temp files", async () => {
  const dir = path.join(home, "Tabby");
  await install({ TABBY_ZIP: await makeZip("1.0.0", { "service-worker.js": "old", "gone.js": "x" }) });
  const r = await install({ TABBY_ZIP: await makeZip("1.1.0", { "service-worker.js": "new", "added.js": "y" }) });
  expect(r.code).toBe(0);
  expect(r.out).toContain("Updated Tabby 1.0.0 → 1.1.0");
  expect(listFiles(dir)).toEqual(["added.js", "manifest.json", "service-worker.js"]);
  expect(readFileSync(path.join(dir, "service-worker.js"), "utf8")).toBe("new");
  expect(versionIn(dir)).toBe("1.1.0");
});

test("re-running with the installed version says so and changes nothing", async () => {
  const zip = await makeZip("1.0.0", { "a.js": "a" });
  await install({ TABBY_ZIP: zip });
  const r = await install({ TABBY_ZIP: zip });
  expect(r.code).toBe(0);
  expect(r.out).toContain("already installed");
});

test("an existing install in ~/Downloads/tabby-1.1.1 is updated there, keeping Chrome's link to its data", async () => {
  const legacy = path.join(home, "Downloads", "tabby-1.1.1");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(path.join(legacy, "manifest.json"), JSON.stringify({ name: "Tabby", version: "2.6.1" }));
  const r = await install({ TABBY_ZIP: await makeZip("2.7.0", { "a.js": "a" }) });
  expect(r.code).toBe(0);
  expect(versionIn(legacy)).toBe("2.7.0");
  expect(existsSync(path.join(home, "Tabby"))).toBe(false);
});

test("a ZIP that is not Tabby is refused and the installed version is untouched", async () => {
  await install({ TABBY_ZIP: await makeZip("1.0.0", { "a.js": "keep" }) });
  const r = await install({ TABBY_ZIP: await makeZip("9.9.9", { "a.js": "evil" }, "Not Tabby") });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("not Tabby");
  expect(readFileSync(path.join(home, "Tabby", "a.js"), "utf8")).toBe("keep");
});

test("a corrupt download is refused and the installed version is untouched", async () => {
  await install({ TABBY_ZIP: await makeZip("1.0.0", { "a.js": "keep" }) });
  const junk = path.join(home, "junk.zip"); writeFileSync(junk, "not a zip");
  const r = await install({ TABBY_ZIP: junk });
  expect(r.code).not.toBe(0);
  expect(versionIn(path.join(home, "Tabby"))).toBe("1.0.0");
});

test("it will not overwrite a folder that holds something other than Tabby", async () => {
  const other = path.join(home, "Other Extension");
  mkdirSync(other); writeFileSync(path.join(other, "manifest.json"), JSON.stringify({ name: "Other", version: "1.0" }));
  const r = await install({ TABBY_ZIP: await makeZip("1.0.0", { "a.js": "a" }), TABBY_DIR: other });
  expect(r.code).not.toBe(0);
  expect(JSON.parse(readFileSync(path.join(other, "manifest.json"), "utf8")).name).toBe("Other");
});

test("a first install still succeeds and explains the setup when the clipboard is unavailable", async () => {
  const bin = mkdtempSync(path.join(tmpdir(), "tabby-bin-"));
  writeFileSync(path.join(bin, "pbcopy"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const r = await install({ TABBY_ZIP: await makeZip("1.0.0", { "a.js": "a" }), PATH: `${bin}:${process.env.PATH}` });
  rmSync(bin, { recursive: true, force: true });
  expect(r.code).toBe(0);
  expect(r.out).toContain("Load unpacked");
  expect(r.out).not.toContain("clipboard");
});
