declare const TABBY_BUILD_VERSION: string | undefined;
export const BUILD_VERSION: string | null = typeof TABBY_BUILD_VERSION === "undefined" ? null : TABBY_BUILD_VERSION;

export type ReloadReason = "folder-updated" | "stale-code" | null;

export function reloadReason(onDisk: string | undefined, running: string, codeVersion: string | null | undefined): ReloadReason {
  if (!onDisk) return null;
  if (onDisk !== running) return "folder-updated";
  if (codeVersion === null) return null;
  if (codeVersion !== onDisk) return "stale-code";
  return null;
}

export async function reloadOnce(reason: Exclude<ReloadReason, null>, version: string): Promise<boolean> {
  if (reason === "folder-updated") { chrome.runtime.reload(); return true; }
  const { staleReloadTried } = await chrome.storage.local.get("staleReloadTried") as { staleReloadTried?: string };
  if (staleReloadTried === version) return false;
  await chrome.storage.local.set({ staleReloadTried: version });
  chrome.runtime.reload();
  return true;
}

async function diskVersion(): Promise<string | undefined> {
  const onDisk = await (await fetch(chrome.runtime.getURL("manifest.json"), { cache: "no-store" })).json() as { version?: string };
  return onDisk.version;
}

export async function reloadIfFolderUpdated(): Promise<void> {
  try {
    const onDisk = await diskVersion();
    const reason = reloadReason(onDisk, chrome.runtime.getManifest().version, BUILD_VERSION);
    if (reason && onDisk) await reloadOnce(reason, onDisk);
  } catch {}
}

export async function reloadIfWorkerStale(): Promise<void> {
  try {
    const onDisk = await diskVersion();
    const running = chrome.runtime.getManifest().version;
    if (reloadReason(onDisk, running, BUILD_VERSION) === "folder-updated") { await reloadOnce("folder-updated", onDisk!); return; }
    const answer = await chrome.runtime.sendMessage({ type: "build-version" }).catch(() => null) as { ok?: boolean; version?: string } | null;
    if (!answer) { if (onDisk) await reloadOnce("stale-code", onDisk); return; }
    const reason = reloadReason(onDisk, running, answer.ok ? answer.version ?? null : undefined);
    if (reason && onDisk) await reloadOnce(reason, onDisk);
  } catch {}
}
