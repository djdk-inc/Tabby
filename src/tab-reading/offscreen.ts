// Entry point for offscreen.html: answers the worker's page-reading requests with Gemini Nano.
import { OFFSCREEN_TARGET, readPage } from "./nano.ts";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== OFFSCREEN_TARGET) return;
  readPage(message.request).then(sendResponse, (error) => sendResponse({ ok: false, error: `Gemini Nano failed: ${error.message}`, transient: true }));
  return true;
});
