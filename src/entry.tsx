import { isTauri, invoke } from "@tauri-apps/api/core";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { platform } from "@tauri-apps/plugin-os";
import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import {
  ANDROID_APP_HOME_HREF,
  selectTakosumiEntry,
  webHomeInstallRequest,
} from "./web-connections.ts";
import {
  markInstallHandoffHandled,
  subscribeWebHomeInstallHandoff,
  type ParsedInstallHandoffDeepLink,
} from "./install-handoff.ts";
import { WebHome } from "./web-home.tsx";
import { clearWebProfileData } from "./web-profile-data.ts";
import { createWebPermissionPrompts, type WebPermissionPrompts } from "./web-permissions.ts";
import { openWebConnection, recoverWebProfile } from "./web-profile-recovery.ts";
import { BOOTSTRAP_EVENT, createBootstrapObserver } from "./fixture-bootstrap.ts";
import "./web-home.css";

// Static dependencies have already evaluated. Times stay in this document's
// browser Performance domain; neither this event nor a JSX ref proves paint/AX.
const observeBootstrap = createBootstrapObserver({
  enabled: (import.meta as ImportMeta & { readonly env?: Readonly<Record<string, unknown>> })
    .env?.VITE_TAKOSUMI_FIXTURE_BOOTSTRAP === "1",
  send: (payload) => invoke("plugin:event|emit", { event: BOOTSTRAP_EVENT, payload }),
  now: () => performance.now(),
});
observeBootstrap("entry");

// Keep the old native client and its saved credentials intact during migration.
// It is never initialized by the Web path (including its native fetch hook).
let storage: Storage | undefined;
observeBootstrap("storage_begin");
try {
  storage = localStorage;
  observeBootstrap("storage_end");
} catch {
  /* The UI reports saving unavailable. */
  observeBootstrap("storage_unavailable");
}
observeBootstrap("selection_begin");
const tauri = isTauri();
let os: string | undefined;
try { if (tauri) os = platform(); } catch { /* Keep Web entry usable. */ }
const entry = selectTakosumiEntry(location.search, storage, os === "android");
const web = entry === "web";
observeBootstrap("selection_end");
const legacyNavigation = document.getElementById("legacy-navigation");
if (legacyNavigation) legacyNavigation.hidden = web;
if (!web) {
  observeBootstrap("legacy");
  legacyNavigation?.querySelector("a")?.addEventListener("click", (event) => {
    event.preventDefault();
    location.replace("?web-client=1");
  });
  const appHome = entry === "app-home";
  if (appHome) {
    const back = legacyNavigation?.querySelector("a");
    if (back) back.textContent = "Webホームに戻る";
  }
  void import("./main.tsx").then(({ mountTakosumiMobile }) => mountTakosumiMobile(appHome));
} else {
  const [canClearData, setCanClearData] = createSignal(false);
  const [canRecover, setCanRecover] = createSignal(false);
  const [permissionPrompts, setPermissionPrompts] = createSignal<WebPermissionPrompts>();
  const [pendingInstallHandoff, setPendingInstallHandoff] =
    createSignal<ParsedInstallHandoffDeepLink>();
  if (tauri) {
    void invoke<unknown>("plugin:app-screen|capabilities").then((value) => {
      setCanClearData(typeof value === "object" && value !== null &&
        (value as Record<string, unknown>).clearProfile === true);
      setCanRecover(typeof value === "object" && value !== null &&
        (value as Record<string, unknown>).recoverProfile === true);
      if (typeof value === "object" && value !== null &&
        (value as Record<string, unknown>).permissionPrompts === true) {
        setPermissionPrompts(createWebPermissionPrompts(invoke));
      }
    }).catch(() => { /* Unsupported engines must not advertise data deletion. */ });
    const foregroundShellForValidHandoff = (result: ParsedInstallHandoffDeepLink) => {
      if (result.ok && (os === "ios" || os === "android")) {
        void invoke("plugin:app-screen|show_shell").catch(() => undefined);
      }
    };
    void subscribeWebHomeInstallHandoff(
      { getCurrent, onOpenUrl },
      (result, meta) => {
        setPendingInstallHandoff(result);
        if (!meta.fromCurrent) foregroundShellForValidHandoff(result);
      },
      {
        isPending: () => pendingInstallHandoff() !== undefined,
        onRepeatLiveHandoff: foregroundShellForValidHandoff,
      },
    );
  }
  render(() => <WebHome storage={storage} allowLegacyMobile={os === "android" || os === "ios"}
    appHomeHref={os === "android" ? ANDROID_APP_HOME_HREF : undefined} observeBootstrap={observeBootstrap}
    clearData={canClearData() ? (connection) => clearWebProfileData(connection, invoke) : undefined}
    recover={canRecover() ? (connection, ticket) => recoverWebProfile(connection, ticket, invoke) : undefined}
    permissionPrompts={permissionPrompts()}
    installHandoff={pendingInstallHandoff()}
    dismissInstallHandoff={(expected) => {
      const current = pendingInstallHandoff();
      if (expected && current !== expected) return;
      if (current?.rawUrl) markInstallHandoffHandled(current.rawUrl);
      setPendingInstallHandoff(undefined);
    }}
    open={async (connection, installHandoff) => {
    if (isTauri()) {
      await openWebConnection(connection, invoke, installHandoff);
    } else {
      // Browser preview uses an ordinary Web page, with no native capabilities.
      if (connection.profile !== "shared") {
        throw new Error("このブラウザでは、分離されたログイン領域を開けません。端末のTakosumi Appで開いてください。");
      }
      const targetUrl = installHandoff
        ? webHomeInstallRequest(connection, installHandoff).url
        : `${connection.origin}/`;
      location.assign(targetUrl);
    }
  }} />, document.getElementById("root")!);
  observeBootstrap("render_returned");
}
