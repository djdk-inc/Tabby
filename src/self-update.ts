// Tabby is installed unpacked: an update replaces the files in its folder. Two things can then lag:
//  1. Chrome still runs the old version (manifest on disk is newer than the running manifest).
//  2. Chrome reports the new manifest but kept the old service worker code (seen after a folder update
//     followed by a browser restart): pages run new code while the worker runs old code.
// Both are fixed by chrome.runtime.reload(). The build stamps its version into the code
// (TABBY_BUILD_VERSION), so code can tell which version it is, independent of the manifest.

declare const TABBY_BUILD_VERSION: string | undefined;
/** The version this code was built as; null when the source runs unbuilt (unit tests). */
export const BUILD_VERSION: string | null = typeof TABBY_BUILD_VERSION === "undefined" ? null : TABBY_BUILD_VERSION;

export type ReloadReason = "folder-updated" | "stale-code" | null;

// Pure decision: why (if at all) to reload. `codeVersion` is the version of the code asking (or, from a
// page, the worker's answer: undefined when the worker is too old to answer).
export function reloadReason(onDisk: string | undefined, running: string, codeVersion: string | null | undefined): ReloadReason {
  if (!onDisk) return null;
  if (onDisk !== running) return "folder-updated";
  if (codeVersion === null) return null; // unbuilt source: nothing to compare
  if (codeVersion !== onDisk) return "stale-code";
  return null;
}

// A stale-code reload is attempted once per version: if Chrome still serves old code after a reload,
// reloading again would only loop (closing the popup each time).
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

/** In the worker: reload when the folder holds a newer version, or this worker's code is not the folder's. */
export async function reloadIfFolderUpdated(): Promise<void> {
  try {
    const onDisk = await diskVersion();
    const reason = reloadReason(onDisk, chrome.runtime.getManifest().version, BUILD_VERSION);
    if (reason && onDisk) await reloadOnce(reason, onDisk);
  } catch {}
}

/** In a page (fresh code from disk): also reload when the worker runs other code than the folder holds. */
export async function reloadIfWorkerStale(): Promise<void> {
  try {
    const onDisk = await diskVersion();
    const running = chrome.runtime.getManifest().version;
    if (reloadReason(onDisk, running, BUILD_VERSION) === "folder-updated") { await reloadOnce("folder-updated", onDisk!); return; }
    // Workers before 2.6.3 do not know this message and answer { ok: false }: they are stale by definition.
    const answer = await chrome.runtime.sendMessage({ type: "build-version" }).catch(() => null) as { ok?: boolean; version?: string } | null;
    if (!answer) return;
    const reason = reloadReason(onDisk, running, answer.ok ? answer.version ?? null : undefined);
    if (reason && onDisk) await reloadOnce(reason, onDisk);
  } catch {}
}
