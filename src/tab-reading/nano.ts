// Offscreen document: runs Chrome's on-device Gemini Nano for page reading.
// The Prompt API exists only in documents (not service workers), so the worker hands pages to this page one at a time.
import { DIGEST_SCHEMA, DIGEST_SYSTEM } from "./core.ts";

export const OFFSCREEN_TARGET = "tab-reading-offscreen";
export interface NanoReply { ok: boolean; reply?: string; error?: string; transient?: boolean; pageOnly?: boolean }

const OPTIONS: LanguageModelCreateCoreOptions = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }]
};
let base: Promise<LanguageModel> | null = null;

// One session holds the system prompt; each page gets a fresh clone so pages never share context.
function baseSession(): Promise<LanguageModel> {
  base ||= LanguageModel.create({ ...OPTIONS, initialPrompts: [{ role: "system", content: DIGEST_SYSTEM }] })
    .catch((error) => { base = null; throw error; });
  return base;
}

export async function nanoUnavailableReason(): Promise<NanoReply | null> {
  if (typeof LanguageModel === "undefined") return { ok: false, error: "Gemini Nano isn't available in this version of Chrome. Choose Claude under Tab reading in Settings." };
  const availability = await LanguageModel.availability(OPTIONS);
  if (availability === "unavailable") return { ok: false, error: "Gemini Nano isn't available on this computer. Choose Claude under Tab reading in Settings." };
  if (availability === "downloadable") return { ok: false, error: "Gemini Nano isn't downloaded yet. Turn tab reading off and on in Settings to download it." };
  if (availability === "downloading") return { ok: false, error: "Gemini Nano is downloading. Reading starts when it's ready.", transient: true };
  return null;
}

export async function readPage(request: string): Promise<NanoReply> {
  const unavailable = await nanoUnavailableReason();
  if (unavailable) return unavailable;
  const session = await (await baseSession()).clone();
  try {
    return { ok: true, reply: await session.prompt(request, { responseConstraint: DIGEST_SCHEMA }) };
  } catch (error) {
    return { ok: false, error: `Gemini Nano could not read this page: ${(error as Error).message}`, pageOnly: true };
  } finally {
    session.destroy();
  }
}

// Downloading the model needs a user gesture, so the dashboard starts it from the Settings switch.
export async function downloadNano(onProgress: (fraction: number) => void): Promise<void> {
  const session = await LanguageModel.create({
    ...OPTIONS,
    monitor: (m) => m.addEventListener("downloadprogress", (event) => onProgress((event as ProgressEvent).loaded))
  });
  session.destroy();
}
