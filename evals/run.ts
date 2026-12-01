// Runs the eval corpus against the real core logic and compares with baseline.json.
//   bun run evals            score, fail on any regression against the baseline
//   bun run evals --update   accept the current results as the new baseline
// A regression is a case that passed in the baseline and fails now; it fails the run (and CI).
// A case that newly passes is reported so the baseline can be updated in the same PR.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { canonicalUrl, focusLimitExceeded, groupTitle, isFocusScheduleActive, savedUrls } from "../src/core";
import { cases, type EvalCase } from "./cases";

interface Result { kind: EvalCase["kind"]; name: string; pass: boolean; got: unknown; expected: unknown }

function evaluate(c: EvalCase): Result {
  let got: unknown, expected: unknown;
  try {
    switch (c.kind) {
      case "grouping": got = groupTitle(c.url, c.mode, c.icons ?? false); expected = c.expected; break;
      case "dedupe": got = canonicalUrl(c.a, c.stripTracking ?? true) === canonicalUrl(c.b, c.stripTracking ?? true); expected = c.same; break;
      case "focus": got = focusLimitExceeded(c.tab, c.prior, [c.tab, ...c.others], c.domains); expected = c.expected; break;
      case "schedule": got = isFocusScheduleActive(new Date(...c.at), c.start, c.end, c.days); expected = c.expected; break;
      case "saved": got = savedUrls([{ windows: c.windows }], c.filter).map((e) => e.url); expected = c.expected; break;
    }
  } catch (error) {
    got = `threw: ${(error as Error).message}`;
    expected = "kind" in c ? (c as { expected?: unknown; same?: unknown }).expected ?? (c as { same?: unknown }).same : undefined;
  }
  return { kind: c.kind, name: c.name, pass: JSON.stringify(got) === JSON.stringify(expected), got, expected };
}

const root = path.resolve(import.meta.dir);
const baselinePath = path.join(root, "baseline.json");
const key = (r: { kind: string; name: string }) => `${r.kind}: ${r.name}`;

const names = new Set<string>();
for (const c of cases) {
  if (names.has(key(c))) throw new Error(`Duplicate eval case: ${key(c)}`);
  names.add(key(c));
}

const results = cases.map(evaluate);
const baseline: Record<string, boolean> = (() => { try { return JSON.parse(readFileSync(baselinePath, "utf8")).cases; } catch { return {}; } })();

const kinds = [...new Set(results.map((r) => r.kind))];
console.log("Tabby evals\n");
for (const kind of kinds) {
  const of = results.filter((r) => r.kind === kind);
  const passed = of.filter((r) => r.pass).length;
  console.log(`  ${kind.padEnd(9)} ${String(passed).padStart(3)}/${of.length}  ${((100 * passed) / of.length).toFixed(0)}%`);
}
const total = results.filter((r) => r.pass).length;
console.log(`  ${"overall".padEnd(9)} ${String(total).padStart(3)}/${results.length}  ${((100 * total) / results.length).toFixed(1)}%\n`);

const regressions = results.filter((r) => !r.pass && baseline[key(r)] === true);
const improvements = results.filter((r) => r.pass && baseline[key(r)] === false);
const unbaselined = results.filter((r) => !(key(r) in baseline));
const knownGaps = results.filter((r) => !r.pass && baseline[key(r)] === false);

const show = (r: Result) => `    ${key(r)}\n      expected ${JSON.stringify(r.expected)}, got ${JSON.stringify(r.got)}`;
if (knownGaps.length) console.log(`Known gaps (failing in the baseline too):\n${knownGaps.map(show).join("\n")}\n`);
if (improvements.length) console.log(`Improvements (now passing; run \`bun run evals --update\`):\n${improvements.map(show).join("\n")}\n`);
if (regressions.length) console.log(`REGRESSIONS (passed in the baseline, fail now):\n${regressions.map(show).join("\n")}\n`);

mkdirSync(path.resolve("work"), { recursive: true });
writeFileSync(path.resolve("work/evals.json"), JSON.stringify({ total: results.length, passed: total, results }, null, 2));

if (process.argv.includes("--update")) {
  writeFileSync(baselinePath, `${JSON.stringify({ note: "Per-case pass/fail accepted as the baseline. Regenerate with `bun run evals --update`.", cases: Object.fromEntries(results.map((r) => [key(r), r.pass])) }, null, 2)}\n`);
  console.log(`Baseline updated: ${total}/${results.length} passing.`);
} else {
  const newFailing = unbaselined.filter((r) => !r.pass);
  if (newFailing.length) console.log(`New cases failing (not in the baseline; fix them or accept with --update):\n${newFailing.map(show).join("\n")}\n`);
  if (regressions.length || newFailing.length) process.exit(1);
  console.log(regressions.length ? "" : "No regressions against the baseline.");
}
