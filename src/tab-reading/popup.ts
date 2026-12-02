// Popup entry: the ask box sits above Organize, Sessions, and Settings, only when the Tabs list feature is on.
import { DEFAULTS } from "../../extension/core.js";
import { mountAsk } from "./ask.ts";

const { settings } = await chrome.storage.local.get("settings");
if ({ ...DEFAULTS, ...(settings || {}) }.tabFeaturesEnabled) mountAsk(document.querySelector<HTMLElement>("#ask")!, { closeOnPick: true });
