export class UserFacingError extends Error {}

export function reportPageErrors(page: string): void {
  const send = (error: unknown) => {
    const err = error as { message?: unknown; stack?: unknown } | null;
    chrome.runtime.sendMessage({
      type: "log-error", source: `page:${page}`, message: String(err?.message ?? error), stack: typeof err?.stack === "string" ? err.stack : null
    }).catch(() => {});
  };
  addEventListener("error", (event) => send((event as ErrorEvent).error || (event as ErrorEvent).message));
  addEventListener("unhandledrejection", (event) => send((event as PromiseRejectionEvent).reason));
}
