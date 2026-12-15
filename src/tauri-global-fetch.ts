const TAURI_INTERNAL_SCHEMES = new Set(["ipc:", "tauri:", "asset:", "blob:", "data:"]);
const TAURI_INTERNAL_HOSTS = new Set([
  "ipc.localhost",
  "tauri.localhost",
  "asset.localhost",
]);
const ORIGINAL_WEBVIEW_FETCH = Symbol("takosumi.originalWebViewFetch");

type TaggedFetch = typeof fetch & { [ORIGINAL_WEBVIEW_FETCH]?: typeof fetch };

export type SafeFetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function readRawCurrentOrigin(): string | undefined {
  const origin = globalThis.location?.origin;
  return typeof origin === "string" && origin !== "" && origin !== "null"
    ? origin
    : undefined;
}

function normalizeHttpOrigin(origin: string | undefined): string | undefined {
  if (typeof origin !== "string" || origin === "" || origin === "null") return undefined;
  try {
    const parsed = new URL(origin);
    return parsed.origin !== "null" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

export function isTauriInternalOrSameOriginRequest(
  input: RequestInfo | URL,
  currentOrigin: string | undefined = readRawCurrentOrigin(),
): boolean {
  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : typeof input?.url === "string"
          ? input.url
          : "";
  let parsed: URL;
  try {
    parsed = currentOrigin ? new URL(rawUrl, currentOrigin) : new URL(rawUrl);
  } catch {
    // Relative or non-standard URL without a base belongs to the WebView.
    return true;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (TAURI_INTERNAL_SCHEMES.has(protocol)) return true;
  if (protocol !== "http:" && protocol !== "https:") return true;
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (TAURI_INTERNAL_HOSTS.has(hostname)) return true;
  const canonicalOrigin = normalizeHttpOrigin(currentOrigin);
  if (canonicalOrigin && parsed.origin !== "null" && parsed.origin === canonicalOrigin) {
    return true;
  }
  return false;
}

export function createTauriGlobalFetch(
  originalFetch: typeof fetch,
  safeTauriFetch: SafeFetchLike,
  currentOrigin?: string,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const resolvedOrigin =
      currentOrigin !== undefined ? currentOrigin : readRawCurrentOrigin();
    if (isTauriInternalOrSameOriginRequest(input, resolvedOrigin)) {
      return originalFetch.call(globalThis, input, init);
    }
    return safeTauriFetch(input, init);
  }) as typeof fetch;
}

export function installTauriGlobalFetch(
  safeTauriFetch: SafeFetchLike,
  currentOrigin?: string,
): typeof fetch {
  const currentFetch = globalThis.fetch as TaggedFetch;
  const baseWebViewFetch = currentFetch[ORIGINAL_WEBVIEW_FETCH] ?? currentFetch;
  const wrapped = createTauriGlobalFetch(
    baseWebViewFetch,
    safeTauriFetch,
    currentOrigin,
  ) as TaggedFetch;
  wrapped[ORIGINAL_WEBVIEW_FETCH] = baseWebViewFetch;
  globalThis.fetch = wrapped;
  return wrapped;
}
