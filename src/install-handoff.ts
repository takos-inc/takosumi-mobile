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
  | { readonly ok: true; readonly handoff: TakosumiInstallHandoff }
  | { readonly ok: false; readonly error: string };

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

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

/**
 * Enforces exact UTF-8 byte limits and literal `?`/`#` return_uri checks so
 * TypeScript matches the native Rust, Swift, and Kotlin validators identically.
 */
export function hasValidInstallHandoffBytes(
  handoff: TakosumiInstallHandoff,
  fullUrl?: string,
): boolean {
  if (fullUrl !== undefined && utf8ByteLength(fullUrl) > 4_096) return false;
  for (const field of [handoff.source, handoff.git, handoff.ref, handoff.name]) {
    if (field !== undefined && utf8ByteLength(field) > 4_096) return false;
  }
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
    };
  }
  return { ok: true, handoff };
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
): NativeBridge {
  const handledLaunchPayloads = new Set<string>();
  const onLaunchPayload = bridge.onLaunchPayload;

  const intercept = (
    payload: string,
    isInitialLaunch: boolean,
  ): string | undefined => {
    const parsed = parseInstallHandoffDeepLink(payload);
    if (!parsed) return payload;
    if (isInitialLaunch && handledLaunchPayloads.has(payload)) {
      return undefined;
    }
    handledLaunchPayloads.add(payload);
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
  options: { readonly isPending?: () => boolean } = {},
): Promise<() => void> {
  let disposed = false;
  let lastRawUrl: string | undefined;
  let liveRevision = 0;
  let initialSeen = new Set<string>();
  let unlisten: (() => void) | undefined;

  const deliver = (urls: readonly string[] | null | undefined, fromCurrent: boolean) => {
    if (disposed || !urls?.length) return;
    for (const raw of urls) {
      if (typeof raw !== "string") continue;
      const parsed = parseInstallHandoffDeepLink(raw);
      if (!parsed) continue;
      if (fromCurrent && initialSeen.has(raw)) continue;
      if (!fromCurrent) {
        initialSeen.add(raw);
        liveRevision += 1;
      }
      if (raw === lastRawUrl && options.isPending?.()) continue;
      lastRawUrl = raw;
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
