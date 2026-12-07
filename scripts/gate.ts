import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";

export type Selection = "none" | "partial" | "full";
export type Step = { name: string; cmds: string[][]; env?: Record<string, string>; browser?: { scope: string[]; count: number } };
export type Plan = { changed: string[] | null; selection: Selection; first: Step[]; steps: Step[] };
type Result = { name: string; status: "PASS" | "FAIL" | "STAMP"; seconds: number; log: string; note?: string };
type Stamp = { tree: string; at: string; steps: Record<string, string[] | "all"> };

const root = path.resolve(import.meta.dir, "..");
const GATE_DIR = path.join(root, "work/gate");
const CORES = availableParallelism();
const DOCS = /(\.md$|^LICENSE$|^docs\/)/;
const UNIT = /^tests\/unit\/[^/]+\.test\.ts$/;
const SPEC = /^tests\/e2e\/[^/]+\.spec\.ts$/;
const EVALS = /^evals\/(cases\.ts|baseline\.json|run\.ts)$/;
const CHROME = /^tests\/chrome\/update\.ts$/;
const SANDBOXED = process.env.SANDBOX_RUNTIME === "1";
const EVAL_SHARDS = Number(process.env.TABBY_EVAL_SHARDS) || 4;
const PW_WORKERS = Number(process.env.TABBY_PW_WORKERS) || 3;
const BROWSERS = Number(process.env.TABBY_GATE_BROWSERS) || 8;

function git(args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
}

const lines = (text: string): string[] => text.split("\n").filter((l) => l.length > 0);

export function defaultBase(): string {
  try { return git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]); } catch { return "origin/main"; }
}

export function changedFiles(base: string): string[] | null {
  let committed: string[];
  try { committed = lines(git(["diff", "--name-only", `${base}...HEAD`])); } catch { return null; }
  const working = lines(git(["diff", "--name-only", "HEAD"]));
  const untracked = lines(git(["ls-files", "--others", "--exclude-standard"]));
  return [...new Set([...committed, ...working, ...untracked])].sort();
}

const dir = (name: string) => path.join(GATE_DIR, name);
const deps: Step = { name: "deps", cmds: [["bun", "install", "--frozen-lockfile"]] };
const check: Step = { name: "check", cmds: [["bun", "scripts/check.ts"]] };
const types: Step[] = [
  { name: "types", cmds: [["bunx", "tsc", "-p", "."]] },
  { name: "types:e2e", cmds: [["bunx", "tsc", "-p", "tests/e2e"]] },
  { name: "types:chrome", cmds: [["bunx", "tsc", "-p", "tests/chrome"]] }
];
const unit = (files: string[]): Step => ({
  name: "unit",
  cmds: [["bun", "test", `--parallel=${CORES}`, ...(files.length ? files.map((f) => `./${f}`) : ["./tests/unit"])]]
});
const evals: Step = {
  name: "evals",
  cmds: [["bun", "evals/run.ts"]],
  env: { TABBY_EVALS_DIST: dir("evals/dist"), TABBY_EVAL_SHARDS: String(EVAL_SHARDS) },
  browser: { scope: [], count: EVAL_SHARDS }
};
const e2e = (specs: string[]): Step => ({
  name: "e2e",
  cmds: [["bun", "scripts/build.ts"], ["bunx", "playwright", "test", ...specs]],
  env: { TABBY_OUTDIR: dir("e2e/dist"), TABBY_EXTENSION_PATH: dir("e2e/dist"), TABBY_PW_OUT: dir("e2e"), TABBY_PW_WORKERS: String(PW_WORKERS) },
  browser: { scope: specs, count: PW_WORKERS }
});
const release: Step = {
  name: "release",
  cmds: [["bun", "scripts/package.ts", "--test"]],
  env: { TABBY_PW_OUT: dir("release"), TABBY_PW_WORKERS: String(PW_WORKERS) },
  browser: { scope: [], count: PW_WORKERS }
};
const chrome: Step = {
  name: "chrome",
  cmds: [["bun", "tests/chrome/update.ts"]],
  env: { TABBY_RELEASE_DIR: dir("chrome/release") },
  browser: { scope: [], count: 1 }
};

export function planFor(changed: string[] | null, full: boolean): Plan {
  if (changed === null || full) {
    return { changed, selection: "full", first: [deps], steps: [check, ...types, unit([]), chrome, evals, e2e([]), release] };
  }
  const live = changed.filter((p) => !DOCS.test(p));
  if (live.length === 0) return { changed, selection: "none", first: [], steps: [] };
  if (live.some((p) => !(UNIT.test(p) || SPEC.test(p) || EVALS.test(p) || CHROME.test(p)))) return { ...planFor(changed, true), changed };
  const present = live.filter((p) => existsSync(path.join(root, p)));
  const units = present.filter((p) => UNIT.test(p));
  const specs = present.filter((p) => SPEC.test(p));
  const steps: Step[] = [check, ...types];
  if (units.length) steps.push(unit(units));
  if (present.some((p) => CHROME.test(p))) steps.push(chrome);
  if (present.some((p) => EVALS.test(p))) steps.push(evals);
  if (specs.length) steps.push(e2e(specs));
  return { changed, selection: "partial", first: [deps], steps };
}

function treeState(): { tree: string; clean: boolean } {
  return { tree: git(["rev-parse", "HEAD^{tree}"]), clean: git(["status", "--porcelain"]) === "" };
}

function stampPath(tree: string): string {
  return path.join(path.resolve(root, git(["rev-parse", "--git-common-dir"])), "tabby-gate", `${tree}.json`);
}

function readStamp(tree: string): Stamp | null {
  try { return JSON.parse(readFileSync(stampPath(tree), "utf8")) as Stamp; } catch { return null; }
}

function covers(stamp: Stamp | null, step: Step): boolean {
  const ran = stamp?.steps[step.name];
  if (!ran || !step.browser) return false;
  return ran === "all" || (step.browser.scope.length > 0 && step.browser.scope.every((s) => ran.includes(s)));
}

function writeStamp(tree: string, passed: Step[]): void {
  const stamp = readStamp(tree) ?? { tree, at: "", steps: {} };
  for (const step of passed) {
    const before = stamp.steps[step.name];
    const scope = step.browser!.scope;
    stamp.steps[step.name] = scope.length === 0 || before === "all" ? "all" : [...new Set([...(before ?? []), ...scope])];
  }
  stamp.at = new Date().toISOString();
  mkdirSync(path.dirname(stampPath(tree)), { recursive: true });
  writeFileSync(stampPath(tree), `${JSON.stringify(stamp, null, 2)}\n`);
}

let freeBrowsers = BROWSERS;
const waitingForBrowsers: (() => void)[] = [];
async function takeBrowsers(n: number): Promise<number> {
  const want = Math.min(n, BROWSERS);
  while (freeBrowsers < want) await new Promise<void>((resolve) => waitingForBrowsers.push(resolve));
  freeBrowsers -= want;
  return want;
}
function giveBrowsers(n: number): void {
  freeBrowsers += n;
  for (const wake of waitingForBrowsers.splice(0)) wake();
}

async function execute(step: Step, stamp: Stamp | null): Promise<Result> {
  const log = path.join(GATE_DIR, `${step.name.replace(":", "-")}.log`);
  const started = performance.now();
  const elapsed = () => (performance.now() - started) / 1000;
  if (SANDBOXED && step.browser) {
    if (covers(stamp, step)) {
      writeFileSync(log, `Ran green outside the sandbox on this tree at ${stamp!.at}.\n`);
      return { name: step.name, status: "STAMP", seconds: elapsed(), log, note: `ran green outside the sandbox on this tree at ${stamp!.at}` };
    }
    writeFileSync(log, [
      "Chromium and Google Chrome can't start inside the Claude Code sandbox (it denies their Mach service registration).",
      "Run `bun run test` on this commit with a clean tree (it runs outside the sandbox), then push again."
    ].join("\n") + "\n");
    return { name: step.name, status: "FAIL", seconds: elapsed(), log, note: "needs a browser: run `bun run test` outside the sandbox first" };
  }
  const held = step.browser ? await takeBrowsers(step.browser.count) : 0;
  let out = held ? `# started after ${elapsed().toFixed(1)}s waiting for ${held} of ${BROWSERS} browser slots\n` : "", code = 0;
  for (const cmd of step.cmds) {
    out += `$ ${cmd.join(" ")}\n`;
    const proc = Bun.spawn(cmd, { cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...step.env } });
    const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    out += stdout + stderr;
    code = exit;
    if (code !== 0) break;
  }
  if (held) giveBrowsers(held);
  writeFileSync(log, out);
  return { name: step.name, status: code === 0 ? "PASS" : "FAIL", seconds: elapsed(), log };
}

function report(r: Result): void {
  console.log(`${r.status.padEnd(5)} ${r.name.padEnd(13)} ${r.seconds.toFixed(1).padStart(6)}s  ${path.relative(root, r.log)}${r.note ? `  (${r.note})` : ""}`);
}

function describe(plan: Plan): void {
  console.log(plan.changed ? `${plan.changed.length} changed files` : "full run (no --base/--changed, or the base is not in this clone)");
  console.log(`selection: ${plan.selection}`);
  if (plan.steps.some((s) => s.browser)) console.log(`browsers: at most ${BROWSERS} at once (evals ${EVAL_SHARDS}, Playwright ${PW_WORKERS} workers per suite, real Chrome 1)`);
  if (plan.selection === "none") console.log("  nothing to run (documents only)");
  for (const s of plan.first) console.log(`  first:      ${s.name}`);
  for (const s of plan.steps) console.log(`  concurrent: ${s.name} — ${s.cmds.map((c) => c.join(" ")).join(" && ")}`);
  if (SANDBOXED && plan.steps.some((s) => s.browser)) console.log("  sandboxed: browser steps need a green run of this tree from outside the sandbox (`bun run test`)");
}

export async function runGate(plan: Plan): Promise<boolean> {
  describe(plan);
  if (plan.selection === "none") return true;
  const started = performance.now();
  rmSync(GATE_DIR, { recursive: true, force: true });
  mkdirSync(GATE_DIR, { recursive: true });
  const before = treeState();
  const stamp = SANDBOXED && before.clean ? readStamp(before.tree) : null;
  const done: Result[] = [];
  for (const step of plan.first) {
    const r = await execute(step, stamp);
    report(r);
    done.push(r);
    if (r.status === "FAIL") break;
  }
  if (done.every((r) => r.status !== "FAIL")) {
    done.push(...await Promise.all(plan.steps.map(async (s) => { const r = await execute(s, stamp); report(r); return r; })));
  }
  const failed = done.filter((r) => r.status === "FAIL");
  const shown = new Set<string>();
  for (const r of failed) {
    const tail = readFileSync(r.log, "utf8").trimEnd().split("\n").slice(-30).join("\n");
    console.log(`--- ${r.name} (${path.relative(root, r.log)})${shown.has(tail) ? " same as above" : `\n${tail}`}`);
    shown.add(tail);
  }
  if (!SANDBOXED) {
    const after = treeState();
    const passed = plan.steps.filter((s) => s.browser && done.some((r) => r.name === s.name && r.status === "PASS"));
    if (before.clean && after.clean && before.tree === after.tree && passed.length) writeStamp(after.tree, passed);
  }
  const wall = (performance.now() - started) / 1000;
  console.log(failed.length
    ? `gate RED: ${failed.map((r) => r.name).join(", ")} failed (${done.length - failed.length}/${done.length} passed) in ${wall.toFixed(1)}s`
    : `gate GREEN: ${done.length}/${done.length} steps in ${wall.toFixed(1)}s`);
  return failed.length === 0;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--base");
  const selective = at >= 0 || args.includes("--changed");
  const base = at >= 0 && args[at + 1] ? args[at + 1]! : defaultBase();
  const plan = planFor(selective ? changedFiles(base) : null, !selective);
  if (args.includes("--dry-run")) describe(plan);
  else process.exit((await runGate(plan)) ? 0 : 1);
}
