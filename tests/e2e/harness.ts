// Shared browser-test harness: one way to launch Chromium with the real unpacked extension, and
// local servers so no test depends on the internet.
//
// Real-world hosts the tests use (example.com, iana.org, x.com) resolve to a local HTTPS server
// through --host-resolver-rules. Its self-signed certificate is generated per test run (nothing
// secret is committed); Chromium ignores certificate errors. The proxy is bypassed so a CI or
// corporate proxy cannot fail a test.
import { chromium, type BrowserContext } from "@playwright/test";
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

if (!fs.existsSync(path.join(extensionPath, "manifest.json"))) {
  throw new Error(`No built extension at ${extensionPath}. Run \`bun run build\` first (bun run test:e2e does this).`);
}

export async function launch(profilePath: string, servers: Pick<Servers, "httpsPort">, extensionDir = extensionPath): Promise<BrowserContext> {
  const rules = MAPPED_HOSTS.map((host) => `MAP ${host} 127.0.0.1:${servers.httpsPort}`).join(",");
  return chromium.launchPersistentContext(profilePath, {
    // New headless mode (channel "chromium") loads MV3 extensions without opening windows; TABBY_HEADED=1 to watch.
    // TABBY_CHROMIUM_PATH points at another Chromium/Chrome for Testing build (branded Chrome cannot load unpacked extensions).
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

// Chrome's display string for arrow keys changed across versions ("Right" vs "Right Arrow").
export function normalizeShortcut(shortcut = ""): string {
  return shortcut.replace(/ Arrow\b/g, "");
}

// Starts Chrome on an updated install folder with the new code running. Chrome caches an extension's
// service worker script in the profile ("Service Worker"), and after a folder update plus a restart it
// can keep running the cached old code; Tabby then reloads itself (see the stale-worker tests). What
// happens to an automation-loaded extension after that reload differs between Chromium builds, so tests
// that are about something else start from the state the fix produces: the cache cleared, new code running.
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
