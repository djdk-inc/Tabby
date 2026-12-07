import { chromium, type BrowserContext, type Worker } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

export const extensionPath = path.resolve(process.env.TABBY_EXTENSION_PATH || "dist");
export const headed = process.env.TABBY_HEADED === "1";
export const MAPPED_HOSTS = ["example.com", "www.iana.org", "iana.org", "x.com"];

const fixtures = path.resolve("tests/fixtures");
function fixtureFor(url = ""): string {
  const file = url.startsWith("/links") ? "links.html" : url.startsWith("/audio") ? "audio.html" : url.startsWith("/b") ? "b.html" : "a.html";
  return fs.readFileSync(path.join(fixtures, file), "utf8");
}
const handler: http.RequestListener = (req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(fixtureFor(req.url));
};

let tls: { key: Buffer; cert: Buffer } | undefined;
function testCertificate(): { key: Buffer; cert: Buffer } {
  if (tls) return tls;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tabby-tls-"));
  try {
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=tabby-test",
      "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")
    ], { stdio: "ignore" });
    tls = { key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "cert.pem")) };
    return tls;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export interface Servers { origin: string; httpsPort: number; close(): Promise<void> }

export async function startServers(): Promise<Servers> {
  const plain = http.createServer(handler).listen(0, "127.0.0.1");
  const secure = https.createServer(testCertificate(), handler).listen(0, "127.0.0.1");
  await Promise.all([plain, secure].map((s) => new Promise((resolve) => s.once("listening", resolve))));
  const port = (s: http.Server) => (s.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port(plain)}`,
    httpsPort: port(secure),
    close: () => Promise.all([plain, secure].map((s) => new Promise((resolve) => s.close(resolve)))).then(() => {})
  };
}

export async function launch(profilePath: string, servers: Pick<Servers, "httpsPort">, extensionDir = extensionPath): Promise<BrowserContext> {
  if (!fs.existsSync(path.join(extensionDir, "manifest.json"))) {
    throw new Error(`No built extension at ${extensionDir}. Run \`bun run build\` first (bun run test:e2e does this).`);
  }
  const rules = MAPPED_HOSTS.map((host) => `MAP ${host} 127.0.0.1:${servers.httpsPort}`).join(",");
  return chromium.launchPersistentContext(profilePath, {
    channel: "chromium",
    executablePath: process.env.TABBY_CHROMIUM_PATH || undefined,
    headless: !headed,
    ignoreHTTPSErrors: true,
    args: [
      `--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`,
      "--no-first-run", "--no-default-browser-check",
      `--host-resolver-rules=${rules}`, "--ignore-certificate-errors", "--no-proxy-server"
    ]
  });
}

export async function extensionIdOf(context: BrowserContext): Promise<string> {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  return new URL(worker.url()).host;
}

export async function extensionWorker(context: BrowserContext, id: string, timeout = 30_000): Promise<Worker> {
  const keeper = await context.newPage();
  await keeper.goto(`chrome-extension://${id}/manifest.json`);
  const waiting = new Map<Worker, Promise<Worker | null>>();
  const ready = (worker: Worker) => worker.evaluate(async () => {
    const g = globalThis as any;
    while (g.serviceWorker?.state !== "activated" || typeof g.chrome?.runtime?.reload !== "function") await new Promise((r) => setTimeout(r, 20));
  }).then(() => worker, () => { waiting.delete(worker); return null; });
  const pause = () => new Promise<null>((r) => setTimeout(() => r(null), 250));
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const worker of context.serviceWorkers()) if (worker.url().includes(id) && !waiting.has(worker)) waiting.set(worker, ready(worker));
    const found = await Promise.race([...waiting.values(), pause()].map((p) => p.then((w) => w ?? pause())));
    if (found) return found;
  }
  throw new Error(`Tabby's service worker never got its extension APIs within ${timeout}ms`);
}

export function normalizeShortcut(shortcut = ""): string {
  return shortcut.replace(/ Arrow\b/g, "");
}

export async function launchUpdated(profilePath: string, servers: Pick<Servers, "httpsPort">, folder: string, id: string, version: string): Promise<BrowserContext> {
  fs.rmSync(path.join(profilePath, "Default", "Service Worker"), { recursive: true, force: true });
  const context = await launch(profilePath, servers, folder);
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${id}/dashboard.html`, { timeout: 10_000 });
    const answer = await page.evaluate(() => (globalThis as any).chrome.runtime.sendMessage({ type: "build-version" }));
    if (answer?.version !== version) throw new Error(`expected Tabby ${version} running from ${folder}, got ${JSON.stringify(answer)}`);
  } finally { await page.close().catch(() => {}); }
  return context;
}
