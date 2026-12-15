import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import {
  ensureFreshMobileSession,
  formatMobilePreviewDate,
  loadMobileAccounts,
  mobileAccountIdentity,
  mobileErrorMessage,
  setActiveMobileAccount,
  type MobileSession,
  type MobileRetiredAccountScope,
  type NativeBridge,
  type TakosumiInstallHandoff,
} from "@takosjp/mobile-kit";
import {
  defineMobileHostActions,
  MobilePreviewCard,
  MobilePreviewList,
  MobilePreviewSection,
  renderMobileClientApp,
  type MobileShellMetric,
} from "@takosjp/mobile-kit/solid";
import {
  approveRun,
  approveRestoreRun,
  canApproveRun,
  canCancelRun,
  cancelRun,
  loadHome,
  loadLauncherHome,
  loadRun,
  loadWorkspaceHome,
  type MobileApp,
  type MobileCapsule,
  type MobileRun,
  type TakosumiMobileHome,
} from "./api.ts";
import {
  createProductAppScreenOpener,
  createProductNativeBridge,
  createProductPushNative,
  createProductStoreOpener,
  isUnsupportedTauriDesktop,
  productPlatform,
} from "./native.ts";
import {
  appDisplayName,
  appRoleLabel,
  appStateLabel,
  isAttentionRun,
  launcherAppsFromHome,
  legacyWorkspaceOptions,
  mobileHomeTitle,
  pendingApprovalCount,
  runStatusLabel,
  runTypeLabel,
} from "./home-presentation.ts";
import { AppLauncher } from "./app-launcher.tsx";
import { androidAppHomeBridge, androidAppHomeScreens } from "./android-app-home.ts";
import { fetchIconDataUrl, rasterizeIconPng } from "./app-icons.ts";
import type { AppScreenAction, AppScreenOpener } from "./app-screen-native.ts";
import { withAppScreenDeepLinks } from "./deep-links.ts";
import {
  installHandoffProductLabel,
  installHandoffSourceLabel,
  markInstallHandoffHandled,
  resolveInstallHandoffTargetUrl,
  withInstallHandoffDeepLinks,
} from "./install-handoff.ts";
import {
  createLauncherController,
  type LauncherController,
} from "./launcher-controller.ts";
import {
  type ChooserRequest,
  createOpenRouter,
  type OpenContext,
  openContextFromSession,
  openScope,
  type OpenRouter,
  type RecentApp,
} from "./open-routing.ts";
import { productAdapter } from "./product.ts";
import { withAccountRemovalHook } from "./push-account-hook.ts";
import { deviceLanguage } from "./push-instance.ts";
import { createPushManager, pushOrigins, type PushManager } from "./push-manager.ts";
import type { NotificationReceived, NotificationTap, PushNative } from "./push-native.ts";
import { normalizeRelayOrigin } from "./push-relay.ts";
import {
  accountForTap,
  createPendingNotification,
  routeNotification,
  tapIsForSession,
  type PendingNotifications,
} from "./push-routing.ts";
import { PushSettings } from "./push-settings.tsx";
import { RunScreen } from "./run-screen.tsx";
import { reconcileScopedHome } from "./scoped-home.ts";
import { authorizeRunMutation } from "./security.ts";
import {
  createDeepLinkOpener,
  readKnownTakosumiOrigins,
  rememberTakosumiOrigins,
  savedAccountOrigins,
} from "./takosumi-origins.ts";
import { takosumiOrigins } from "./url-policy.ts";
import "./styles.css";

/** Takosumi's own notifications, as the home needs them. */
interface NotificationWiring {
  readonly manager: PushManager;
  readonly pending: PendingNotifications;
  /** Subscribe to notifications that arrived while the app is open. */
  readonly onReceived: (handler: (event: NotificationReceived) => void) => () => void;
}

/** Pending `/install` handoff received via Universal Link, App Link, or `takosumi://install`. */
interface InstallHandoffWiring {
  readonly pending: () => TakosumiInstallHandoff | undefined;
  readonly clear: (expected?: TakosumiInstallHandoff) => void;
}

/** How apps open: the router, its chooser, recent apps and bar actions. */
interface OpenRouting {
  readonly router: OpenRouter;
  readonly platform: string;
  readonly openWeb: (url: string) => Promise<void>;
  readonly openStore: (url: string) => Promise<void>;
  readonly setContext: (context: OpenContext | undefined) => void;
  readonly context: () => OpenContext | undefined;
  readonly chooser: () => ChooserRequest | undefined;
  readonly closeChooser: () => void;
  readonly recent: () => readonly RecentApp[];
  readonly setRecent: (recent: readonly RecentApp[]) => void;
  readonly pendingAction: () => AppScreenAction | undefined;
  readonly clearPendingAction: () => void;
}

const homeOwnerScopes = new WeakMap<object, string>();

function rememberHomeOwner<Home extends object>(home: Home, session: MobileSession): Home {
  homeOwnerScopes.set(home, mobileAccountIdentity(session));
  return home;
}

const metrics = [
  {
    label: "サービス",
    value: (home) => home?.apps.length || home?.capsules.length,
  },
  {
    label: "実行中",
    value: (home) =>
      home?.runs.filter(
        (run) => run.status === "queued" || run.status === "running",
      ).length,
  },
  {
    label: "要対応",
    value: (home) => home?.runs.filter(isAttentionRun).length,
  },
  {
    // The unread count is Takosumi's own data (Runs waiting for this
    // account's approval), never a count of notifications.
    label: "承認待ち",
    value: (home) => pendingApprovalCount(home),
  },
] satisfies readonly MobileShellMetric<TakosumiMobileHome>[];

const actions = defineMobileHostActions<TakosumiMobileHome>([
  { label: "ストア", description: "サービスを追加", path: "/new" },
  { label: "通知", description: "要対応と更新を確認", path: "/notifications" },
  { label: "サービス", description: "すべてのサービス", path: "/services" },
  { label: "設定", description: "アカウント", path: "/settings" },
]);

export function mountTakosumiMobile(appHome = false) {
  if (isUnsupportedTauriDesktop()) renderUnsupportedDesktop();
  else startTakosumiMobile(appHome && productPlatform() === "android");
}

function startTakosumiMobile(appHome: boolean) {
  const bridge = createProductNativeBridge();
  const baseBridge = appHome ? androidAppHomeBridge(bridge) : bridge;
  const baseOpener = createProductAppScreenOpener(baseBridge);
  const [context, setContext] = createSignal<OpenContext>();
  const platform = productPlatform();
  const retireNativeAppHomeProfile = async (payload: {
    readonly profile?: string;
    readonly scope: string;
  }) => {
    const result = await invoke<{ retired?: boolean }>("plugin:app-screen|retire_app_home_profile", { payload });
    if (result.retired !== true) throw new Error("ログイン中のアプリを閉じられませんでした。");
  };
  const appHomeScreens = appHome ? androidAppHomeScreens({
    opener: baseOpener,
    activeScope: () => context()?.scope,
    retireProfile: retireNativeAppHomeProfile,
  }) : undefined;
  const opener = appHomeScreens?.opener ?? baseOpener;
  const retireAppHomeAccount = platform === "android" ? async (account: { hostUrl: string; accountId?: string }) => {
    if (!account.accountId) return;
    const scope = await openScope(new URL(account.hostUrl).origin, account.accountId);
    if (context()?.scope === scope) setContext(undefined);
    if (appHomeScreens) {
      await appHomeScreens.retire(scope);
    } else {
      await retireNativeAppHomeProfile({ scope });
    }
  } : undefined;
  const openWeb = (url: string) => opener.openWeb(url);
  const openStore = createProductStoreOpener(baseBridge);
  const launcher = createLauncherController({
    opener,
    fetchIcon: (url) => fetchIconDataUrl(url),
    rasterize: (source) => rasterizeIconPng(source),
  });
  const [chooser, setChooser] = createSignal<ChooserRequest>();
  const [recent, setRecent] = createSignal<readonly RecentApp[]>([]);
  const [pendingAction, setPendingAction] = createSignal<AppScreenAction>();
  const [pendingInstallHandoff, setPendingInstallHandoff] =
    createSignal<{ readonly handoff: TakosumiInstallHandoff; readonly rawUrl?: string }>();
  const installHandoff: InstallHandoffWiring = {
    pending: () => pendingInstallHandoff()?.handoff,
    clear: (expected) => {
      const active = pendingInstallHandoff();
      if (!expected || active?.handoff === expected) {
        if (active?.rawUrl) markInstallHandoffHandled(active.rawUrl);
        setPendingInstallHandoff(undefined);
      }
    },
  };
  const router = createOpenRouter({
    opener,
    openInApp: (target, options, isCurrent) => launcher.openTarget(target, options, isCurrent),
    openWeb,
    ...(baseBridge.storage ? { store: baseBridge.storage } : {}),
    platform,
    context,
    showChooser: setChooser,
    onRecentChanged: setRecent,
  });
  const deepLinks = createDeepLinkOpener({
    openUrl: (url, options) => {
      const current = context();
      return launcher.openUrl(url, {
        ...options,
        ...(appHome && current ? { scope: current.scope } : {}),
      });
    },
    platform,
    currentOrigins: () => context()?.accountsOrigins,
    knownOrigins: () =>
      readKnownTakosumiOrigins({ store: baseBridge.storage, adapter: productAdapter }),
    hasSavedAccounts: async () =>
      (await savedAccountOrigins(baseBridge.storage, productAdapter)).length > 0,
    onError: (error) =>
      console.warn(mobileErrorMessage(error, "アプリの画面を開けませんでした。")),
  });
  const routing: OpenRouting = {
    router,
    platform,
    openWeb,
    openStore,
    setContext: (next) => {
      const previous = context();
      if (previous && previous.scope !== next?.scope) {
        setChooser(undefined);
        setRecent([]);
        setPendingAction(undefined);
      }
      setContext(next);
      // A link or app-home bar action that arrived before the session was restored opens now.
      if (next) {
        void deepLinks.sessionReady();
        if (appHome) takeAction();
      }
    },
    context,
    chooser,
    closeChooser: () => setChooser(undefined),
    recent,
    setRecent,
    pendingAction,
    clearPendingAction: () => setPendingAction(undefined),
  };
  // An app screen's bar (開き方を変える, a missing or unverified native app)
  // leaves an action for the shell; take it now and whenever one arrives.
  const takeAction = () => {
    void opener
      .takePendingAction()
      .then((action) => {
        if (!action) return;
        const resolved = appHomeScreens
          ? appHomeScreens.resolvePendingAction(action)
          : action.key.startsWith("app-home:")
            ? undefined
            : action;
        if (resolved) setPendingAction(resolved);
      })
      .catch(() => undefined);
  };
  void opener.onActionPending(() => {
    if (!appHome || context()) takeAction();
  }).catch(() => undefined);
  if (!appHome) takeAction();
  // Keep the native push adapter available in app-home too so sign-out cleanup
  // and startup reconciliation always remove retired push subscriptions; only
  // notification UI and tap navigation stay disabled in app-home.
  const pushNative = createProductPushNative();
  // Signing out of an instance removes its pusher and relay subscription
  // while the session it had can still authenticate.
  const nativeBridge = withAccountRemovalHook(
    withInstallHandoffDeepLinks(
      withAppScreenDeepLinks(baseBridge, (link) => {
        if (!link.ok) {
          console.warn(`Ignored app screen link: ${link.error}`);
          return;
        }
        // A link names a page to show inside Takosumi, judged with every known
        // Takosumi origin. It neither resumes nor becomes the app's remembered
        // last page: only pages the person reaches from the app itself are.
        void deepLinks.open(link.url);
      }),
      (result) => {
        if (!result.ok) {
          if (result.rawUrl) markInstallHandoffHandled(result.rawUrl);
          console.warn(`Ignored install handoff link: ${result.error}`);
          return;
        }
        setPendingInstallHandoff({ handoff: result.handoff, rawUrl: result.rawUrl });
      },
    ),
    productAdapter,
    (session) => push.manager.accountRemoving(session),
    undefined,
    retireAppHomeAccount,
  );
  const push = createNotificationWiring(pushNative, nativeBridge, { listenReceived: !appHome });
  const render = () =>
    renderShell({
      nativeBridge,
      launcher,
      opener,
      routing,
      push,
      installHandoff,
      appHome,
      retireAppHomeAccount,
    });

  // A tapped notification names its instance and account: make that account
  // the active one, then (re)start the shell, which restores its session and
  // opens the notification's page. Taps that arrive while the shell runs for
  // the same account open at once.
  const takeTap = async (tap: NotificationTap | undefined): Promise<boolean> => {
    if (!tap) return false;
    const list = await loadMobileAccounts({ adapter: productAdapter, nativeBridge });
    const account = accountForTap(tap, list.accounts);
    if (!account) return false;
    const switching = list.activeId !== account.id;
    if (switching) {
      await setActiveMobileAccount({ adapter: productAdapter, nativeBridge, accountId: account.id });
    }
    push.pending.set({
      identity: mobileAccountIdentity(account),
      ...(tap.navigate ? { navigate: tap.navigate } : {}),
    });
    return switching;
  };
  void (async () => {
    // Cold start: the tap that launched the app is waiting natively.
    if (!appHome) {
      await takeTap(await pushNative?.takePendingTap().catch(() => undefined)).catch(() => false);
    }
    render();
    if (!pushNative) return;
    if (!appHome) {
      await pushNative
        .onTap(() => {
          void pushNative
            .takePendingTap()
            .then(takeTap)
            .then((switched) => {
              if (switched) render();
            })
            .catch((error) => console.warn(mobileErrorMessage(error, "通知を開けませんでした。")));
        })
        .catch(() => undefined);
      await pushNative.onTokenRefresh((token) => void push.manager.tokenRefreshed(token)).catch(() => undefined);
    }
    // Subscriptions of accounts that are gone, orphaned keys, failed deletions.
    const accounts = await loadMobileAccounts({ adapter: productAdapter, nativeBridge }).catch(() => undefined);
    if (accounts) await push.manager.reconcile(accounts.accounts).catch(() => undefined);
  })();
}

function createNotificationWiring(
  native: PushNative | undefined,
  nativeBridge: NativeBridge,
  options: { readonly listenReceived?: boolean } = {},
): NotificationWiring {
  const env = import.meta.env as Record<string, string | undefined>;
  const manager = createPushManager({
    native,
    relayOrigin: normalizeRelayOrigin(env.VITE_TAKOSUMI_PUSH_RELAY_ORIGIN),
    fetch: (input, init) => globalThis.fetch(input, init),
    store: nativeBridge.storage,
    secureStore: nativeBridge.secureStore,
    freshSession: (session) =>
      ensureFreshMobileSession({ adapter: productAdapter, nativeBridge, session }),
    lang: () => deviceLanguage(typeof navigator === "undefined" ? undefined : navigator.language),
  });
  const receivedHandlers = new Set<(event: NotificationReceived) => void>();
  if (options.listenReceived !== false) {
    void native
      ?.onReceived((event) => {
        for (const handler of receivedHandlers) handler(event);
      })
      .catch(() => undefined);
  }
  return {
    manager,
    pending: createPendingNotification(),
    onReceived(handler) {
      receivedHandlers.add(handler);
      return () => receivedHandlers.delete(handler);
    },
  };
}

function renderShell(input: {
  readonly nativeBridge: NativeBridge;
  readonly launcher: LauncherController;
  readonly opener: AppScreenOpener;
  readonly routing: OpenRouting;
  readonly push: NotificationWiring;
  readonly installHandoff: InstallHandoffWiring;
  readonly appHome?: boolean;
  readonly retireAppHomeAccount?: (account: MobileRetiredAccountScope) => Promise<void>;
}) {
  const { nativeBridge, launcher, opener, routing, push, installHandoff, appHome } = input;
  renderMobileClientApp<TakosumiMobileHome>({
    adapter: productAdapter,
    createNativeBridge: () => nativeBridge,
    onAccountScopeRetired: async (scope) => {
      await input.retireAppHomeAccount?.(scope);
      await push.manager.accountScopeRetired(scope);
    },
    loadHome: async (session) =>
      rememberHomeOwner(
        await (appHome ? loadLauncherHome(session) : loadHome(session)),
        session,
      ),
    sessionUnlock: {
      restoreMode: "required",
      prompt: {
        title: "Takosumi",
        message: "管理セッションを開きます",
        allowDeviceCredential: true,
        confirmationRequired: true,
      },
    },
    homeLabel: "ホーム",
    copy: {
      eyebrow: "YOUR SERVICES, IN YOUR POCKET",
      // Mirror of takosumi/dashboard/public/tako.png, the canonical Takosumi
      // mark named by docs/reference/design-language.md; `brandMark` stays as
      // the fallback glyph.
      brandLogoUrl: "/brand/takosumi.png",
      brandMark: "T",
      onboardingTitle: "Takosumiを持ち歩こう",
      summary:
        "サービスの確認、通知、承認をスマホから。Cloudにもself-hostにも接続できます。",
      manualActionLabel: "Takosumiに接続",
      manualActionDescription:
        "app.takosumi.com または自分のTakosumi URLを入力",
      connectLabel: "Takosumi URL",
      qrActionLabel: "接続QRを読み取る",
      discoveredHeading: "Takosumiが見つかりました",
      oidcSignInLabel: "ログイン",
      discoveryDetailsLabel: "ログイン先の詳細",
      connectRetryLabel: "再試行",
      connectRetryStatus: "ログイン先に接続できませんでした。",
      homeFallbackTitle: "Takosumi",
      refreshLabel: "更新",
      homeTitle: mobileHomeTitle,
      metricsLabel: "現在の状態",
      shortcutsLabel: "メニュー",
      accountsLabel: "接続しているTakosumi",
      savedAccountsLabel: "保存したTakosumi",
      addAccountLabel: "別のTakosumiを追加",
      discoveredWhileSignedInHeading: "別のTakosumiが見つかりました",
      signInToAddLabel: "サインインして追加",
      // Every Takosumi accepts the built-in `takosumi-mobile` client unless its
      // operator turned it off (TAKOSUMI_MOBILE_OIDC_BUILTIN_CLIENT=false).
      signInUnavailableMessage:
        "このTakosumiはTakosumi Mobileのサインインを有効にしていません。運用者に確認してください。",
      signInUnavailableHelpUrl: "https://takosumi.com/docs/reference/api",
      signInUnavailableHelpLabel: "運用者向けの手順",
    },
    metrics: appHome ? [] : metrics,
    hostActions: appHome ? [] : actions,
    reactiveHomeExtra: true,
    renderHomeExtra: (context) => (
      <TakosumiControlHome
        home={context.home}
        session={context.session}
        recoverHomeSession={context.recoverHomeSession}
        nativeBridge={nativeBridge}
        openHostRoute={context.openHostRoute}
        launcher={launcher}
        opener={opener}
        routing={routing}
        push={push}
        installHandoff={installHandoff}
        appHome={appHome}
      />
    ),
  });
}

function renderUnsupportedDesktop() {
  const root = document.getElementById("root");
  if (!root) throw new Error("Mobile app root not found: root");
  const message = document.createElement("main");
  message.className = "unsupported-platform";
  message.setAttribute("role", "alert");
  message.textContent =
    "Takosumi Mobile は iOS / Android 専用です。このデスクトップ版では認証情報を読み込みません。";
  root.replaceChildren(message);
}

function TakosumiControlHome(props: {
  home?: TakosumiMobileHome;
  session: MobileSession;
  recoverHomeSession: (session: MobileSession) => Promise<void>;
  nativeBridge: NativeBridge;
  openHostRoute: (path: string) => Promise<void>;
  launcher: LauncherController;
  opener: AppScreenOpener;
  routing: OpenRouting;
  push: NotificationWiring;
  installHandoff: InstallHandoffWiring;
  appHome?: boolean;
}) {
  const [localHome, setLocalHome] = createSignal<TakosumiMobileHome>();
  const [refreshedSession, setRefreshedSession] = createSignal<{
    base: MobileSession;
    session: MobileSession;
  }>();
  const activeSession = createMemo(() => {
    const refreshed = refreshedSession();
    return refreshed?.base === props.session ? refreshed.session : props.session;
  });
  const current = createMemo(() => {
    const home = localHome() ?? props.home;
    return reconcileScopedHome({
      nextScope: mobileAccountIdentity(props.session),
      nextHome: home,
      nextHomeScope: home ? homeOwnerScopes.get(home) : undefined,
    }).home;
  });
  const launcherApps = createMemo(() => launcherAppsFromHome(current()));
  const [loading, setLoading] = createSignal(false);
  const [status, setStatus] = createSignal<string>();
  /** The Run screen: a Run id and the dashboard page it mirrors. */
  const [runScreen, setRunScreen] = createSignal<{ readonly runId: string; readonly url: string }>();

  createEffect(on(() => [props.home, props.session], () => setLocalHome(undefined)));
  createEffect(on(() => props.session, () => {
    setRefreshedSession(undefined);
  }));
  createEffect(on(() => mobileAccountIdentity(props.session), () => {
    props.routing.setContext(undefined);
    setLoading(false);
    setStatus(undefined);
    setRunScreen(undefined);
  }));
  onCleanup(() => props.routing.setContext(undefined));
  // Choices, recent apps and last pages follow the current instance/account.
  createEffect(() => {
    const session = activeSession();
    void (async () => {
      const store = props.nativeBridge.storage;
      // This instance's Accounts and instance origins join the known list.
      await rememberTakosumiOrigins(store, takosumiOrigins(session));
      const known = await readKnownTakosumiOrigins({ store, adapter: productAdapter });
      const context = await openContextFromSession(session, known);
      if (activeSession() === session && (!props.appHome || session.accountId)) props.routing.setContext(context);
    })().catch(() => {
      if (activeSession() === session) props.routing.setContext(undefined);
    });
  });

  // A tapped notification for this instance and account opens here: a Run in
  // the Run screen, any other page of the instance in the browser view.
  const openPendingNotification = () => {
    if (props.appHome) return;
    const session = activeSession();
    const pending = props.push.pending.takeFor(session);
    if (!pending) return;
    const route = routeNotification(pending.navigate, pushOrigins(session));
    if (route.kind === "run") {
      setRunScreen({ runId: route.runId, url: route.url });
    } else if (route.kind === "page") {
      void openTakosumiPage(route.url);
    }
    void reload();
  };
  createEffect(on(activeSession, () => openPendingNotification()));
  onCleanup(props.push.pending.subscribe(openPendingNotification));
  // A notification for this account while the app is open: the home's counts
  // come from Takosumi, so read them again.
  onCleanup(
    props.push.onReceived((event) => {
      if (tapIsForSession(event, activeSession())) void reload();
    }),
  );

  /** A Takosumi page outside sign-in: the browser view (#7). */
  async function openTakosumiPage(url: string): Promise<boolean> {
    const accountsOrigins = props.routing.context()?.accountsOrigins ?? pushOrigins(activeSession());
    try {
      const context = props.routing.context();
      await props.launcher.openUrl(url, {
        platform: props.routing.platform,
        accountsOrigins: [...accountsOrigins],
        ...(props.appHome && context ? { scope: context.scope } : {}),
      });
      return true;
    } catch (error) {
      setStatus(mobileErrorMessage(error, "ページを開けませんでした。"));
      return false;
    }
  }

  async function confirmInstallHandoff(handoff: TakosumiInstallHandoff) {
    const resolution = resolveInstallHandoffTargetUrl(handoff, activeSession());
    if (!resolution.ok) return;
    const opened = await openTakosumiPage(resolution.url);
    if (opened) props.installHandoff.clear(handoff);
  }

  function openRun(run: MobileRun) {
    // The dashboard is served where the instance's notifications point: its
    // Accounts (issuer) origin, which is usually the instance origin too.
    const origins = pushOrigins(activeSession());
    const origin = origins[1] ?? origins[0]!;
    setRunScreen({ runId: run.id, url: `${origin}/runs/${encodeURIComponent(run.id)}` });
  }

  const attentionRuns = createMemo(() =>
    (current()?.runs ?? []).filter(isAttentionRun),
  );
  const recentRuns = createMemo(() => (current()?.runs ?? []).slice(0, 8));
  const capsuleName = (run: MobileRun) => {
    const app = current()?.apps.find((app) => app.capsuleId === run.capsuleId);
    return app
      ? appDisplayName(app)
      : current()?.capsules.find((capsule) => capsule.id === run.capsuleId)?.name ??
          "Takosumi operation";
  };

  async function reload(workspaceId?: string) {
    if (props.appHome) return; // The launcher refreshes through loadLauncherHome in the shell.
    setLoading(true);
    setStatus(undefined);
    const session = activeSession();
    try {
      const home = current();
      const refreshed = home?.workspace
        ? await loadWorkspaceHome(
            session,
            workspaceId ?? home.workspace.id,
            home.workspaces,
          )
        : await loadHome(session);
      if (activeSession() === session) setLocalHome(rememberHomeOwner(refreshed, session));
    } catch (error) {
      if (activeSession() === session) setStatus(mobileErrorMessage(error, "更新できませんでした。"));
    } finally {
      setLoading(false);
    }
  }

  async function approve(run: MobileRun): Promise<boolean> {
    setLoading(true);
    const base = props.session;
    try {
      const input = {
        session: activeSession(),
        nativeBridge: props.nativeBridge,
        run,
        authorize: async () =>
          await authorizeRunMutation({
            bridge: props.nativeBridge,
            intent: {
              kind: "approve",
              run,
              capsuleName: capsuleName(run),
            },
          }),
      };
      const result =
        run.type === "restore"
          ? await approveRestoreRun(input)
          : await approveRun(input);
      if (props.session !== base) {
        setLoading(false);
        return true;
      }
      setRefreshedSession({ base, session: result.session });
      setStatus(
        run.type === "restore"
          ? "復元を承認しました。"
          : "変更を承認しました。",
      );
      await reload();
      return true;
    } catch (error) {
      if (props.session === base) setStatus(mobileErrorMessage(error, "承認できませんでした。"));
      setLoading(false);
      return false;
    }
  }

  async function cancel(run: MobileRun): Promise<boolean> {
    setLoading(true);
    const base = props.session;
    try {
      const result = await cancelRun({
        session: activeSession(),
        nativeBridge: props.nativeBridge,
        run,
        authorize: async () =>
          await authorizeRunMutation({
            bridge: props.nativeBridge,
            intent: {
              kind: "cancel",
              run,
              capsuleName: capsuleName(run),
            },
          }),
      });
      if (props.session !== base) {
        setLoading(false);
        return true;
      }
      setRefreshedSession({ base, session: result.session });
      setStatus("キャンセルを受け付けました。");
      await reload();
      return true;
    } catch (error) {
      if (props.session === base) setStatus(mobileErrorMessage(error, "キャンセルできませんでした。"));
      setLoading(false);
      return false;
    }
  }

  return (
    <div class="takosumi-control-home">
      <Show when={legacyWorkspaceOptions(current()).length > 1}>
        <label class="workspace-picker">
          <span>スペース</span>
          <select
            value={current()?.workspace?.id}
            disabled={loading()}
            onChange={(event) => void reload(event.currentTarget.value)}
          >
            <For each={legacyWorkspaceOptions(current())}>
              {(workspace) => (
                <option value={workspace.id}>{workspace.displayName}</option>
              )}
            </For>
          </select>
        </label>
      </Show>

      <Show when={status()}>
        {(message) => <p class="mobile-status">{message()}</p>}
      </Show>

      <Show when={props.installHandoff.pending()}>
        {(handoff) => {
          const resolution = createMemo(() =>
            resolveInstallHandoffTargetUrl(handoff(), activeSession()),
          );
          const resolutionWarning = createMemo(() => {
            const res = resolution();
            if (res.ok) return undefined;
            return res.reason === "host-mismatch"
              ? `この要求は ${res.targetHostUrl} 向けです。上のアカウント切り替えから ${res.targetHostUrl} に切り替えるかサインインしてから続けてください。`
              : "安全な https の Takosumi ホストに接続してから続けてください。";
          });
          const productLabel = createMemo(() =>
            installHandoffProductLabel(handoff()),
          );
          return (
            <section
              class="install-handoff-card"
              aria-label="アプリのインストール要求"
            >
              <header class="install-handoff-header">
                <h3>アプリのインストール要求</h3>
                <p>
                  内容を確認してからインストール画面を開いてください。自動ではインストールされません。
                </p>
              </header>
              <dl class="open-option-facts install-handoff-facts">
                <dt>対象</dt>
                <dd>{installHandoffSourceLabel(handoff())}</dd>
                <Show when={handoff().name && (handoff().git ?? handoff().source)}>
                  {(sourceValue) => (
                    <>
                      <dt>取得元</dt>
                      <dd>{sourceValue()}</dd>
                    </>
                  )}
                </Show>
                <Show when={handoff().sourcePath}>
                  {(sourcePath) => (
                    <>
                      <dt>ソースパス</dt>
                      <dd>{sourcePath()}</dd>
                    </>
                  )}
                </Show>
                <Show when={handoff().path}>
                  {(modulePath) => (
                    <>
                      <dt>構成パス</dt>
                      <dd>{modulePath()}</dd>
                    </>
                  )}
                </Show>
                <Show when={handoff().ref}>
                  {(gitRef) => (
                    <>
                      <dt>バージョン</dt>
                      <dd>{gitRef()}</dd>
                    </>
                  )}
                </Show>
                <Show when={productLabel()}>
                  {(label) => (
                    <>
                      <dt>戻り先アプリ</dt>
                      <dd>{label()}（準備ができたら戻って接続します）</dd>
                    </>
                  )}
                </Show>
                <dt>接続先</dt>
                <dd>{activeSession().hostUrl}</dd>
              </dl>
              <Show when={resolutionWarning()}>
                {(warning) => (
                  <p class="install-handoff-warning" role="alert">
                    {warning()}
                  </p>
                )}
              </Show>
              <div class="run-actions">
                <button
                  type="button"
                  class="text-button"
                  onClick={() => props.installHandoff.clear(handoff())}
                >
                  キャンセル
                </button>
                <Show when={resolution().ok}>
                  <button
                    type="button"
                    class="primary"
                    onClick={() => void confirmInstallHandoff(handoff())}
                  >
                    インストール画面を開く
                  </button>
                </Show>
              </div>
            </section>
          );
        }}
      </Show>

      <Show when={!props.appHome && runScreen()}>
        {(screen) => (
          <RunScreen
            runId={screen().runId}
            host={new URL(activeSession().hostUrl).host}
            loadRun={(runId) => loadRun(activeSession(), runId)}
            appName={capsuleName}
            approve={approve}
            cancel={cancel}
            openDashboard={() => void openTakosumiPage(screen().url)}
            onClose={() => setRunScreen(undefined)}
          />
        )}
      </Show>

      <AppLauncher
        installedOnly={props.appHome}
        session={activeSession()}
        apps={launcherApps()}
        onSessionExpired={props.recoverHomeSession}
        store={props.nativeBridge.storage}
        controller={props.launcher}
        opener={props.opener}
        router={props.routing.router}
        platform={props.routing.platform}
        context={props.routing.context()}
        chooser={props.routing.chooser}
        closeChooser={props.routing.closeChooser}
        recent={props.routing.recent}
        setRecent={props.routing.setRecent}
        pendingAction={props.routing.pendingAction}
        clearPendingAction={props.routing.clearPendingAction}
        openStore={props.routing.openStore}
        {...(props.nativeBridge.writeClipboardText
          ? {
              copyText: (text: string) =>
                props.nativeBridge.writeClipboardText!({ text, label: "URL" }),
            }
          : {})}
      />

      <Show when={!props.appHome}>
      <MobilePreviewSection
        title="要対応"
        detail={attentionDetail(attentionRuns(), pendingApprovalCount(current()))}
      >
        <Show
          when={attentionRuns().length}
          fallback={<p class="empty">いま対応が必要な変更はありません。</p>}
        >
          <MobilePreviewList>
            <For each={attentionRuns().slice(0, 5)}>
              {(run) => (
                <li>
                  <MobilePreviewCard class="attention-card">
                    <RunHeading run={run} capsuleName={capsuleName(run)} />
                    <RunSummary run={run} />
                    <div class="run-actions">
                      <button
                        type="button"
                        class="text-button"
                        onClick={() => openRun(run)}
                      >
                        詳細
                      </button>
                      <Show when={canApproveRun(run)}>
                        <button
                          type="button"
                          class="primary"
                          disabled={loading()}
                          onClick={() => void approve(run)}
                        >
                          {run.type === "restore"
                            ? "復元を承認"
                            : "承認する"}
                        </button>
                      </Show>
                    </div>
                  </MobilePreviewCard>
                </li>
              )}
            </For>
          </MobilePreviewList>
        </Show>
      </MobilePreviewSection>

      <PushSettings session={activeSession()} manager={props.push.manager} />

      <MobilePreviewSection
        title="サービス"
        detail={`${current()?.apps.length || current()?.capsules.length || 0}件`}
      >
        <Show
          when={current()?.apps.length}
          fallback={
            <Show
              when={current()?.capsules.length}
              fallback={
                <p class="empty">
                  サービスはまだありません。ストアから追加できます。
                </p>
              }
            >
              <MobilePreviewList>
                <For each={current()?.capsules.slice(0, 6)}>
                  {(capsule) => (
                    <li>
                      <button
                        type="button"
                        class="capsule-row"
                        onClick={() =>
                          void props.openHostRoute(`/services/${capsule.id}`)
                        }
                      >
                        <CapsuleMark capsule={capsule} />
                        <span>
                          <strong>{capsule.name}</strong>
                          <small>{capsule.environment}</small>
                        </span>
                        <em data-status={capsule.status}>
                          {capsuleStatusLabel(capsule)}
                        </em>
                      </button>
                    </li>
                  )}
                </For>
              </MobilePreviewList>
            </Show>
          }
        >
          <MobilePreviewList>
            <For each={current()?.apps.slice(0, 6)}>
              {(app) => (
                <li>
                  <button
                    type="button"
                    class="capsule-row"
                    onClick={() =>
                      void props.openHostRoute(`/services/${app.capsuleId}`)
                    }
                  >
                    <AppMark app={app} />
                    <span>
                      <strong>{appDisplayName(app)}</strong>
                      <small>
                        {appRoleLabel(app.role)} · {app.ownerDisplayName}
                      </small>
                    </span>
                    <em data-status={app.state}>{appStateLabel(app.state)}</em>
                  </button>
                </li>
              )}
            </For>
          </MobilePreviewList>
        </Show>
      </MobilePreviewSection>

      <MobilePreviewSection
        title="最近の実行"
        detail={`${recentRuns().length}件`}
      >
        <MobilePreviewList>
          <For each={recentRuns()}>
            {(run) => (
              <li>
                <MobilePreviewCard class="run-card">
                  <RunHeading run={run} capsuleName={capsuleName(run)} />
                  <footer>
                    <time>
                      {formatMobilePreviewDate(run.createdAt, "ja-JP")}
                    </time>
                    <div class="run-actions">
                      <Show when={canCancelRun(run)}>
                        <button
                          type="button"
                          class="text-button danger"
                          disabled={loading()}
                          onClick={() => void cancel(run)}
                        >
                          中止
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="text-button"
                        onClick={() => openRun(run)}
                      >
                        開く
                      </button>
                    </div>
                  </footer>
                </MobilePreviewCard>
              </li>
            )}
          </For>
        </MobilePreviewList>
      </MobilePreviewSection>
      </Show>
    </div>
  );
}

function AppMark(props: { app: MobileApp }) {
  return (
    <span class="capsule-mark" aria-hidden="true">
      {appDisplayName(props.app).slice(0, 1).toUpperCase()}
    </span>
  );
}

function RunHeading(props: { run: MobileRun; capsuleName: string }) {
  return (
    <header class="run-heading">
      <span>
        <strong>{props.capsuleName}</strong>
        <small>{runTypeLabel(props.run.type)}</small>
      </span>
      <em data-status={props.run.status}>{runStatusLabel(props.run.status)}</em>
    </header>
  );
}

function RunSummary(props: { run: MobileRun }) {
  const summary = () => props.run.summary;
  return (
    <Show when={summary()}>
      {(value) => (
        <p class="run-summary">
          追加 {value().add ?? 0} ・変更 {value().change ?? 0} ・削除{" "}
          {value().destroy ?? 0}
        </p>
      )}
    </Show>
  );
}

function CapsuleMark(props: { capsule: MobileCapsule }) {
  return (
    <span class="capsule-mark">
      {props.capsule.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function capsuleStatusLabel(capsule: MobileCapsule): string {
  const labels: Record<MobileCapsule["status"], string> = {
    pending: "準備中",
    active: "稼働中",
    stale: "更新あり",
    error: "エラー",
    disabled: "停止中",
    uninstalled: "未インストール",
    destroyed: "削除済み",
  };
  return labels[capsule.status];
}

function attentionDetail(runs: readonly MobileRun[], approvals: number): string {
  if (!runs.length) return "なし";
  const failed = runs.filter((run) => run.status === "failed").length;
  const parts = [
    ...(approvals ? [`承認待ち ${approvals}件`] : []),
    ...(failed ? [`失敗 ${failed}件`] : []),
  ];
  return parts.length ? parts.join("・") : `${runs.length}件`;
}
