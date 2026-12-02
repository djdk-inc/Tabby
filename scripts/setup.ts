import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const hook = process.argv.includes("--hook");

function run(command: string[]): void {
  const result = Bun.spawnSync(command, { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    const output = `${result.stdout.toString()}${result.stderr.toString()}`.trim().split("\n").slice(-5).join("\n");
    throw new Error(`${command.join(" ")} exited ${result.exitCode}\n${output}`);
  }
}

async function chromiumInstalled(): Promise<boolean> {
  const { chromium } = await import("@playwright/test");
  return existsSync(chromium.executablePath());
}

async function setup(): Promise<string[]> {
  run(["bun", "install", "--frozen-lockfile"]);
  const lines = ["dependencies: installed from bun.lock"];
  if (await chromiumInstalled()) {
    lines.push("chromium: present");
  } else {
    run(["bunx", "playwright", "install", "chromium"]);
    lines.push("chromium: installed");
  }
  return lines;
}

try {
  const lines = await setup();
  if (!hook) console.log(lines.join("\n"));
} catch (error) {
  const message = `setup failed: ${error instanceof Error ? error.message : String(error)}`;
  if (!hook) {
    console.error(message);
    process.exit(1);
  }
  console.log(`${message}\nRun \`bun scripts/setup.ts\` to see the full error.`);
}
