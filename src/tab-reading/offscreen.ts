// Entry point for offscreen.html: answers the worker's page-reading and question requests with Gemini Nano.
import { OFFSCREEN_TARGET, askNano, readPage, type NanoReply } from "./nano.ts";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== OFFSCREEN_TARGET) return;
  const work: Promise<NanoReply> = message.type === "ask" ? askNano(message.lines, message.question) : readPage(message.request);
  work.then(sendResponse, (error) => sendResponse({ ok: false, error: `Gemini Nano failed: ${error.message}`, transient: true }));
  return true;
});
