import {
  createMobileConnectUrl,
  normalizeHostUrl,
  parseTakosumiInstallHandoffUrl,
  TAKOSUMI_APP_HANDOFF_PUBLIC_PATH,
  takosumiAppProductLabel,
  type MobileSession,
  type NativeBridge,
  type TakosumiInstallHandoff,
} from "@takosjp/mobile-kit";

export type ParsedInstallHandoffDeepLink =
  | { readonly ok: true; readonly handoff: TakosumiInstallHandoff; readonly rawUrl?: string }
  | { readonly ok: false; readonly error: string; readonly rawUrl?: string };

export type InstallHandoffTargetResolution =
  | {
      readonly ok: true;
      readonly targetHostUrl: string;
      readonly url: string;
    }
  | {
      readonly ok: false;
      readonly reason: "host-mismatch";
      readonly targetHostUrl: string;
      readonly activeHostUrl: string;
    }
  | {
      readonly ok: false;
      readonly reason: "insecure-host";
      readonly activeHostUrl: string;
    };

/**
 * True when a launch payload targets Takosumi's `/install` entry (either
 * `https://<host>/install`, `http://<host>/install`, or `takosumi://install`).
 * Catching every install-shaped link ensures a malformed `/install` URL is
 * rejected here instead of falling through to generic host/route handling.
 */
export function isInstallHandoffDeepLinkCandidate(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol === "takosumi:") {
    return url.hostname === "install";
  }
  if (url.protocol === "https:" || url.protocol === "http:") {
    return url.pathname.startsWith(TAKOSUMI_APP_HANDOFF_PUBLIC_PATH);
  }
  return false;
}

const utf8Encoder = new TextEncoder();
const HANDLED_CURRENT_INSTALL_HANDOFF_KEY = "takosumi.install-handoff.handled-current.v1";

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

export function canonicalHandoffUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    return new URL(trimmed).href;
  } catch {
    return trimmed;
  }
}

function defaultSessionStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

function readHandledCurrentHandoff(
  storage: Pick<Storage, "getItem"> | undefined,
): string | undefined {
  try {
    return storage?.getItem(HANDLED_CURRENT_INSTALL_HANDOFF_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function markInstallHandoffHandled(
  rawUrl: string | undefined,
  storage: Pick<Storage, "setItem"> | undefined = defaultSessionStorage(),
): void {
  if (!rawUrl) return;
  try {
    storage?.setItem(HANDLED_CURRENT_INSTALL_HANDOFF_KEY, canonicalHandoffUrl(rawUrl));
  } catch {
    /* Best-effort reload deduplication within the current process. */
  }
}

function clearHandledCurrentHandoffIfMatches(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  canonical: string,
): void {
  try {
    if (storage?.getItem(HANDLED_CURRENT_INSTALL_HANDOFF_KEY) === canonical) {
      storage.setItem(HANDLED_CURRENT_INSTALL_HANDOFF_KEY, "");
    }
  } catch {
    /* Best-effort reload deduplication within the current process. */
  }
}

/**
 * Enforces exact UTF-8 byte limits and literal `?`/`#` checks across `git`,
 * packed `source` (`//subdir` and `?ref=`), `ref`, `name`, `sourcePath`/`path`,
 * and `returnUri` so TypeScript matches Rust, Swift, and Kotlin identically.
 */
export function hasValidInstallHandoffBytes(
  handoff: TakosumiInstallHandoff,
  fullUrl?: string,
): boolean {
  if (fullUrl !== undefined && utf8ByteLength(fullUrl) > 4_096) return false;
  if (handoff.git !== undefined) {
    if (
      utf8ByteLength(handoff.git) > 2_048 ||
      handoff.git.includes("?") ||
      handoff.git.includes("#")
    ) {
      return false;
    }
  }
  if (handoff.source !== undefined) {
    if (utf8ByteLength(handoff.source) > 2_048 || !handoff.source.startsWith("git::")) {
      return false;
    }
    const rest = handoff.source.slice("git::".length);
    let baseAndSubdir = rest;
    const queryIdx = rest.indexOf("?");
    if (queryIdx >= 0) {
      baseAndSubdir = rest.slice(0, queryIdx);
      const query = rest.slice(queryIdx + 1);
      if (!query || query.includes("?") || query.includes("#")) return false;
      const params = [...new URLSearchParams(query).entries()];
      if (params.length !== 1 || params[0]![0] !== "ref") return false;
      const refVal = params[0]![1];
      if (!refVal || refVal.trim() !== refVal || utf8ByteLength(refVal) > 512) return false;
    }
    const subdirIdx = baseAndSubdir.indexOf("//", "https://".length);
    if (subdirIdx >= 0) {
      const subdir = baseAndSubdir.slice(subdirIdx + 2);
      if (utf8ByteLength(subdir) > 1_024) return false;
    }
  }
  if (handoff.ref !== undefined && utf8ByteLength(handoff.ref) > 512) return false;
  if (handoff.name !== undefined && utf8ByteLength(handoff.name) > 96) return false;
  for (const repoPath of [handoff.sourcePath, handoff.path]) {
    if (repoPath !== undefined && utf8ByteLength(repoPath) > 1_024) return false;
  }
  if (handoff.returnUri !== undefined) {
    if (
      utf8ByteLength(handoff.returnUri) > 2_048 ||
      handoff.returnUri.includes("?") ||
      handoff.returnUri.includes("#")
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Strictly validates an incoming `/install` Universal Link, App Link, or
 * `takosumi://install` payload against the 9-parameter app-handoff whitelist.
 * Returns `undefined` when the payload is not an install handoff link.
 */
export function parseInstallHandoffDeepLink(
  raw: string,
): ParsedInstallHandoffDeepLink | undefined {
  if (!isInstallHandoffDeepLinkCandidate(raw)) return undefined;
  const trimmed = raw.trim();
  const handoff = parseTakosumiInstallHandoffUrl(trimmed);
  if (!handoff || !hasValidInstallHandoffBytes(handoff, trimmed)) {
    return {
      ok: false,
      error: "Install handoff link failed whitelist validation.",
      rawUrl: trimmed,
    };
  }
  return { ok: true, handoff, rawUrl: trimmed };
}

/**
 * Intercepts incoming `https://<host>/install?...` and `takosumi://install?...`
 * deep links before the shared mobile shell sees them.
 *
 * - Valid `https://<host>/install?...` links record the pending install handoff
 *   and forward a clean `takosumi://connect?host_url=<origin>&product=takosumi`
 *   payload so an unsigned-in or differently-connected shell discovers the
 *   requested Takosumi host while keeping the handoff pending across sign-in.
 * - Valid `takosumi://install?...` links record the pending install handoff for
 *   the active connected Takosumi host and consume the raw payload.
 * - Invalid `/install` links are rejected and consumed so malformed params
 *   never leak into generic connect or route handling.
 */
export function withInstallHandoffDeepLinks(
  bridge: NativeBridge,
  onInstallHandoff: (result: ParsedInstallHandoffDeepLink) => void,
  options: { readonly sessionStorage?: Pick<Storage, "getItem" | "setItem"> } = {},
): NativeBridge {
  const handledLaunchPayloads = new Set<string>();
  const onLaunchPayload = bridge.onLaunchPayload;
  const storage = "sessionStorage" in options ? options.sessionStorage : defaultSessionStorage();
  let liveHandoffSeen = false;

  const intercept = (
    payload: string,
    isInitialLaunch: boolean,
  ): string | undefined => {
    const parsed = parseInstallHandoffDeepLink(payload);
    if (!parsed) return payload;
    const canonical = canonicalHandoffUrl(payload);
    if (isInitialLaunch) {
      if (liveHandoffSeen) return undefined;
      if (handledLaunchPayloads.has(canonical)) return undefined;
      if (readHandledCurrentHandoff(storage) === canonical) return undefined;
    } else {
      liveHandoffSeen = true;
      clearHandledCurrentHandoffIfMatches(storage, canonical);
    }
    handledLaunchPayloads.add(canonical);
    onInstallHandoff(parsed);
    if (parsed.ok && parsed.handoff.targetHostUrl) {
      return createMobileConnectUrl({
        scheme: "takosumi",
        hostUrl: parsed.handoff.targetHostUrl,
        product: "takosumi",
      });
    }
    return undefined;
  };

  return {
    ...bridge,
    async getLaunchPayload() {
      const payload = await bridge.getLaunchPayload();
      if (payload === undefined) return undefined;
      return intercept(payload, true);
    },
    ...(onLaunchPayload
      ? {
          onLaunchPayload: async (handler: (payload: string) => void) =>
            await onLaunchPayload((payload) => {
              const forwarded = intercept(payload, false);
              if (forwarded !== undefined) handler(forwarded);
            }),
        }
      : {}),
  };
}

/**
 * Resolves the exact authenticated Takosumi `/install?...` URL to open for a
 * confirmed install handoff. Refuses to open on a mismatched host when the
 * link explicitly named a Takosumi host origin.
 */
export function resolveInstallHandoffTargetUrl(
  handoff: TakosumiInstallHandoff,
  session: Pick<MobileSession, "hostUrl">,
): InstallHandoffTargetResolution {
  const activeHostUrl = normalizeHostUrl(session.hostUrl);
  if (!activeHostUrl.startsWith("https://")) {
    return {
      ok: false,
      reason: "insecure-host",
      activeHostUrl,
    };
  }
  if (handoff.targetHostUrl) {
    const requestedHost = normalizeHostUrl(handoff.targetHostUrl);
    if (requestedHost !== activeHostUrl) {
      return {
        ok: false,
        reason: "host-mismatch",
        targetHostUrl: requestedHost,
        activeHostUrl,
      };
    }
  }
  return {
    ok: true,
    targetHostUrl: activeHostUrl,
    url: `${activeHostUrl}${handoff.installPath}`,
  };
}

export function installHandoffSourceLabel(
  handoff: TakosumiInstallHandoff,
): string {
  if (handoff.name) return handoff.name;
  if (handoff.git) {
    return handoff.git.replace(/^https:\/\//iu, "").replace(/\.git$/iu, "");
  }
  return handoff.source ?? "アプリ";
}

export function installHandoffProductLabel(
  handoff: TakosumiInstallHandoff,
): string | undefined {
  return handoff.product ? takosumiAppProductLabel(handoff.product) : undefined;
}

export interface WebHomeDeepLinkSource {
  readonly getCurrent: () => Promise<readonly string[] | null | undefined>;
  readonly onOpenUrl: (
    handler: (urls: readonly string[]) => void,
  ) => Promise<() => void>;
}

/**
 * Wires Tauri `plugin-deep-link` (`getCurrent()` + `onOpenUrl()`) into the
 * Shared Web Home so incoming `https://<host>/install?...` Universal Links /
 * App Links and `takosumi://install?...` links are validated through
 * `parseInstallHandoffDeepLink` instead of being dropped.
 *
 * Non-`/install` URLs are ignored. Duplicate delivery of the exact same URL
 * during cold startup (`getCurrent()` racing with initial `onOpenUrl()`) is
 * deduplicated while still allowing the same link to be tapped again later.
 */
export async function subscribeWebHomeInstallHandoff(
  deepLink: WebHomeDeepLinkSource,
  onInstallHandoff: (
    result: ParsedInstallHandoffDeepLink,
    meta: { readonly fromCurrent: boolean },
  ) => void,
  options: {
    readonly isPending?: () => boolean;
    readonly onRepeatLiveHandoff?: (result: ParsedInstallHandoffDeepLink) => void;
    readonly sessionStorage?: Pick<Storage, "getItem" | "setItem">;
  } = {},
): Promise<() => void> {
  let disposed = false;
  let lastRawUrl: string | undefined;
  let liveRevision = 0;
  let initialSeen = new Set<string>();
  let unlisten: (() => void) | undefined;
  const storage = "sessionStorage" in options ? options.sessionStorage : defaultSessionStorage();

  const deliver = (urls: readonly string[] | null | undefined, fromCurrent: boolean) => {
    if (disposed || !urls?.length) return;
    for (const raw of urls) {
      if (typeof raw !== "string") continue;
      const parsed = parseInstallHandoffDeepLink(raw);
      if (!parsed) continue;
      const canonical = canonicalHandoffUrl(raw);
      if (fromCurrent && (initialSeen.has(canonical) || readHandledCurrentHandoff(storage) === canonical)) {
        continue;
      }
      if (!fromCurrent) {
        initialSeen.add(canonical);
        liveRevision += 1;
        clearHandledCurrentHandoffIfMatches(storage, canonical);
      }
      if (canonical === lastRawUrl && options.isPending?.()) {
        if (!fromCurrent) options.onRepeatLiveHandoff?.(parsed);
        return;
      }
      lastRawUrl = canonical;
      onInstallHandoff(parsed, { fromCurrent });
      return;
    }
  };

  try {
    const release = await deepLink.onOpenUrl((urls) => deliver(urls, false));
    if (disposed) {
      release();
      return () => {};
    }
    unlisten = release;
  } catch {
    /* Live deep-link listener unavailable; still inspect getCurrent(). */
  }

  try {
    const current = await deepLink.getCurrent();
    if (!disposed && liveRevision === 0) {
      deliver(current, true);
    }
  } catch {
    /* Cold-launch deep link unavailable outside mobile/deep-link runtime. */
  }

  return () => {
    disposed = true;
    unlisten?.();
    unlisten = undefined;
  };
}
