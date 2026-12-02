// Minimal Anthropic Messages API client, called with the user's own key straight from the extension.
import { ReaderError } from "./core.ts";

export interface ClaudeSettings { anthropicApiKey: string; claudeModel: string; claudeEndpoint: string }

export async function askClaude(cfg: ClaudeSettings, system: string, user: string, maxTokens = 300): Promise<string> {
  if (!cfg.anthropicApiKey) throw new ReaderError("Add your Anthropic API key in Settings.");
  let response: Response;
  try {
    response = await fetch(cfg.claudeEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": cfg.anthropicApiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({ model: cfg.claudeModel, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] })
    });
  } catch (error) {
    throw new ReaderError(`Could not reach Anthropic: ${(error as Error).message}`, true);
  }
  const body = await response.json().catch(() => ({})) as { content?: { type: string; text?: string }[]; error?: { message?: string } };
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new ReaderError("Anthropic rejected the API key.");
    const transient = response.status === 408 || response.status === 429 || response.status >= 500;
    throw new ReaderError(`Anthropic returned ${response.status}: ${body.error?.message || response.statusText}`, transient);
  }
  return (body.content || []).filter((part) => part.type === "text").map((part) => part.text || "").join("");
}
