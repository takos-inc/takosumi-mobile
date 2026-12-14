import { addPluginListener, invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import {
  checkPermissions,
  Format,
  requestPermissions,
  scan,
} from "@tauri-apps/plugin-barcode-scanner";
import { authenticate } from "@tauri-apps/plugin-biometric";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { openUrl } from "@tauri-apps/plugin-opener";
import { platform } from "@tauri-apps/plugin-os";
import { load } from "@tauri-apps/plugin-store";
import { Stronghold } from "@tauri-apps/plugin-stronghold";
import {
  createTauriMobileDefaultProductBridge,
  detectTauriRuntime,
  isTauriMobilePlatform,
  type NativeBridge,
} from "@takosjp/mobile-kit";
import {
  type AppScreenInvoke,
  type AppScreenListen,
  type AppScreenOpener,
  createAppScreenOpener,
} from "./app-screen-native.ts";
import { productAdapter } from "./product.ts";
import {
  createTauriPushNative,
  type PushInvoke,
  type PushListen,
  type PushNative,
} from "./push-native.ts";

export function isUnsupportedTauriDesktop(): boolean {
  return detectTauriRuntime() && !isTauriMobilePlatform(platform());
}

/** `ios`, `android`, or `web` for the browser preview. */
export function productPlatform(): string {
  return detectTauriRuntime() && isTauriMobilePlatform(platform()) ? platform() : "web";
}

/**
 * App screens open in the product's native webview plugin on iOS/Android and
 * in the external browser in the web preview.
 */
export function createProductAppScreenOpener(
  bridge: Pick<NativeBridge, "openExternalUrl">,
): AppScreenOpener {
  const mobile = productPlatform() !== "web";
  return createAppScreenOpener({
    ...(mobile
      ? {
          invoke: invoke as AppScreenInvoke,
          listen: addPluginListener as unknown as AppScreenListen,
        }
      : {}),
    platform: productPlatform(),
    openExternalUrl: (url) => bridge.openExternalUrl(url),
  });
}

/**
 * Store pages (App Store, Google Play, F-Droid) through the system, so the
 * store app takes its own links. `NativeBridge.openExternalUrl` would prefer
 * the in-app browser on phones. Web pages go to `AppScreenOpener.openWeb`.
 */
export function createProductStoreOpener(
  bridge: Pick<NativeBridge, "openExternalUrl">,
): (url: string) => Promise<void> {
  if (productPlatform() === "web") return (url) => bridge.openExternalUrl(url);
  return async (url) => await openUrl(url);
}

/** Takosumi's own notifications (the takosumi-push plugin); none in the web preview. */
export function createProductPushNative(): PushNative | undefined {
  if (productPlatform() === "web") return undefined;
  return createTauriPushNative({
    invoke: invoke as PushInvoke,
    listen: addPluginListener as unknown as PushListen,
  });
}

/**
 * Wraps `@tauri-apps/plugin-http` `fetch` so callers requesting `redirect: "error"`
 * or `redirect: "manual"` are honored: `tauri-plugin-http` ignores the standard
 * `RequestInit.redirect` option and only disables redirects via `maxRedirections: 0`.
 */
export function createGuardedTauriFetch(
  baseFetch: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1] & { maxRedirections?: number },
  ) => Promise<Response>,
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const redirect = init?.redirect ?? (input instanceof Request ? input.redirect : undefined);
    if (redirect !== "error" && redirect !== "manual") {
      return await baseFetch(input, init);
    }
    const response = await baseFetch(input, { ...init, maxRedirections: 0 });
    if (redirect === "error" && (response.status === 301 || response.status === 302 ||
      response.status === 303 || response.status === 307 || response.status === 308)) {
      throw new TypeError("Unexpected redirect response.");
    }
    return response;
  }) as typeof fetch;
}

export function createProductNativeBridge(): NativeBridge {
  if (isUnsupportedTauriDesktop()) {
    throw new Error("Takosumi Mobile supports only iOS and Android.");
  }
  if (detectTauriRuntime()) globalThis.fetch = createGuardedTauriFetch(tauriFetch);
  const opener = { openUrl };
  return createTauriMobileDefaultProductBridge({
    productAdapter,
    keychainService: "com.takosumi",
    invoke,
    path: { appDataDir, join },
    deepLink: { getCurrent, onOpenUrl },
    opener,
    store: { load },
    stronghold: Stronghold,
    platform: { platform },
    notification: { isPermissionGranted, requestPermission, sendNotification },
    barcodeScanner: {
      scan,
      qrCodeFormat: Format.QRCode,
      checkPermissions,
      requestPermissions,
    },
    biometric: { authenticate },
    clipboard: { writeText },
  });
}
