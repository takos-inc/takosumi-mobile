import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { TakosumiInstallHandoff } from "@takosjp/mobile-kit";
import {
  CONNECTIONS_KEY,
  OFFICIAL_TAKOSUMI_ORIGIN,
  connectionKey,
  inspectWebConnections,
  newWebConnection,
  webHomeInstallHostOrigin,
  webHomeInstallRequest,
  type WebConnection,
} from "./web-connections.ts";
import {
  installHandoffProductLabel,
  installHandoffSourceLabel,
  type ParsedInstallHandoffDeepLink,
} from "./install-handoff.ts";
import { BrowserRecoveryRequired } from "./web-profile-recovery.ts";
import type { BootstrapStage } from "./fixture-bootstrap.ts";
import {
  permissionLabels,
  type PendingPermission,
  type PermissionAnswer,
  type WebPermissionPrompts,
} from "./web-permissions.ts";

const LAST_OPENED_CONNECTION_KEY = "takosumi.last-opened-connection.v1";

export function WebHome(props: {
  readonly open: (connection: WebConnection, installHandoff?: TakosumiInstallHandoff) => Promise<void>;
  readonly clearData?: (connection: WebConnection) => Promise<void>;
  readonly recover?: (connection: WebConnection, ticket: BrowserRecoveryRequired) => Promise<void>;
  readonly permissionPrompts?: WebPermissionPrompts;
  readonly installHandoff?: ParsedInstallHandoffDeepLink;
  readonly dismissInstallHandoff?: (expected?: ParsedInstallHandoffDeepLink) => void;
  readonly storage?: Pick<Storage, "getItem" | "setItem">;
  readonly allowLegacyMobile?: boolean;
  readonly appHomeHref?: string;
  readonly observeBootstrap?: (stage: BootstrapStage) => void;
}) {
  const observe = (stage: BootstrapStage) => {
    try { props.observeBootstrap?.(stage); } catch { /* Diagnostic only. */ }
  };
  observe("home_init");
  const [connectionsLoaded, setConnectionsLoaded] = createSignal(false);
  const [connections, setConnections] = createSignal<readonly WebConnection[]>([]);
  const [url, setUrl] = createSignal("");
  const [name, setName] = createSignal("");
  const [error, setError] = createSignal("");
  const [opening, setOpening] = createSignal<string>();
  const [lastOpened, setLastOpened] = createSignal<string>();
  const [managing, setManaging] = createSignal(false);
  const [clearCandidate, setClearCandidate] = createSignal<WebConnection>();
  const [clearing, setClearing] = createSignal(false);
  const [status, setStatus] = createSignal("");
  const [recovery, setRecovery] = createSignal<{ connection: WebConnection; ticket: BrowserRecoveryRequired }>();
  const [pendingPermissions, setPendingPermissions] = createSignal<readonly PendingPermission[]>([]);
  const [answering, setAnswering] = createSignal<string>();
  const [selectedHandoffKey, setSelectedHandoffKey] = createSignal<string>();
  let setupDetails: HTMLDetailsElement | undefined;
  let alternateHeading: HTMLHeadingElement | undefined;
  let managementHeading: HTMLHeadingElement | undefined;
  let managementButton: HTMLButtonElement | undefined;
  let loginButton: HTMLButtonElement | undefined;
  let clearButton: HTMLButtonElement | undefined;
  let clearCancel: HTMLButtonElement | undefined;
  let preferencesSource: ReturnType<typeof inspectWebConnections>["source"];
  let permissionRevision = 0;
  createEffect(() => {
    const prompts = props.permissionPrompts;
    if (!prompts) {
      setPendingPermissions([]);
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      // Subscribe before the snapshot, but do not let a delayed reply replace
      // an event received since that request. A failed watch still gets a list.
      try {
        const release = await prompts.watch((list) => {
          if (disposed) return;
          permissionRevision += 1;
          setPendingPermissions(list);
        });
        if (disposed) {
          release();
          return;
        }
        unlisten = release;
      } catch { /* Live updates are unavailable; the snapshot still applies. */ }
      try {
        const revision = permissionRevision;
        const list = await prompts.list();
        if (!disposed && revision === permissionRevision) setPendingPermissions(list);
      } catch { /* An unavailable surface shows no prompts. */ }
    })();
    onCleanup(() => {
      disposed = true;
      permissionRevision += 1;
      unlisten?.();
    });
  });
  const busy = () => Boolean(opening()) || clearing();
  const locked = () => busy() || clearCandidate() !== undefined;
  function reloadConnections() {
    observe("connections_begin");
    const saved = inspectWebConnections(props.storage);
    preferencesSource = saved.source;
    setConnections(saved.connections);
    setConnectionsLoaded(saved.writable);
    setError("");
    observe(saved.writable ? "connections_end" : "connections_failed");
    try {
      const previous = props.storage?.getItem(LAST_OPENED_CONNECTION_KEY);
      setLastOpened(saved.connections.some((connection) => connectionKey(connection) === previous)
        ? previous ?? undefined : undefined);
    } catch { /* The connection list can still be used. */ }
  }
  reloadConnections();

  const firstSignIn = () => connectionsLoaded() && connections().length === 0;
  const singleSignIn = () => connectionsLoaded() && !managing() && connections().length === 1;

  function showManagement(open: boolean) {
    if (!connectionsLoaded() || locked()) return;
    if (!open && setupDetails) setupDetails.open = false;
    setManaging(open);
    queueMicrotask(() => (open ? managementHeading : firstSignIn() ? loginButton : managementButton)?.focus());
  }

  function closeAlternateSignIn() {
    if (!setupDetails || locked()) return;
    setError("");
    setupDetails.open = false;
    setupDetails.querySelector("summary")?.focus();
  }

  function rememberLastOpened(key?: string) {
    setLastOpened(key);
    try {
      props.storage?.setItem(LAST_OPENED_CONNECTION_KEY, key ?? "");
    } catch { /* The connection was already opened. */ }
  }

  function save(next: readonly WebConnection[]): boolean {
    if (!connectionsLoaded() || !props.storage) return false;
    // A second window may have written the preferences since this view loaded.
    const current = inspectWebConnections(props.storage);
    if (!current.writable || current.source?.key !== preferencesSource?.key ||
        current.source?.raw !== preferencesSource?.raw) {
      setManaging(false);
      reloadConnections();
      if (current.writable) setError("ログイン先が別の画面で変更されました。もう一度操作してください。");
      return false;
    }
    try {
      const raw = JSON.stringify(next);
      props.storage.setItem(CONNECTIONS_KEY, raw);
      preferencesSource = { key: CONNECTIONS_KEY, raw };
      setConnections(next);
      return true;
    } catch {
      setError("接続先を保存できませんでした。端末の空き容量と保存設定を確認してください。");
      return false;
    }
  }

  async function open(connection: WebConnection, installHandoff?: TakosumiInstallHandoff): Promise<boolean> {
    if (locked()) return false;
    if (setupDetails) setupDetails.open = false;
    setManaging(false);
    setError("");
    setStatus("");
    setRecovery(undefined);
    if (installHandoff) {
      try {
        webHomeInstallRequest(connection, installHandoff);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "インストール要求の接続先を確認してください。");
        return false;
      }
    }
    setOpening(connectionKey(connection));
    try {
      await props.open(connection, installHandoff);
      rememberLastOpened(connectionKey(connection));
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "接続先を開けませんでした。");
      if (cause instanceof BrowserRecoveryRequired &&
        cause.profile === connection.profile && cause.key === connectionKey(connection)) {
        setRecovery({ connection, ticket: cause });
      }
      return false;
    } finally {
      setOpening(undefined);
    }
  }

  async function openInstallHandoff(
    connection: WebConnection,
    handoff: TakosumiInstallHandoff,
    expected?: ParsedInstallHandoffDeepLink,
  ) {
    const opened = await open(connection, handoff);
    if (opened) props.dismissInstallHandoff?.(expected);
  }

  function addAndOpenInstallHandoff(
    origin: string,
    handoff: TakosumiInstallHandoff,
    expected?: ParsedInstallHandoffDeepLink,
  ) {
    if (!connectionsLoaded() || locked()) return;
    setError("");
    setRecovery(undefined);
    try {
      const next = connections();
      if (next.length >= 32) throw new Error("接続先は32件まで保存できます。");
      const title = origin === OFFICIAL_TAKOSUMI_ORIGIN ? "Takosumi" : originHost(origin);
      const connection = newWebConnection(next, origin, title);
      webHomeInstallRequest(connection, handoff);
      if (save([...next, connection])) {
        if (setupDetails) setupDetails.open = false;
        void openInstallHandoff(connection, handoff, expected);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "接続先を確認してください。");
    }
  }

  async function recover() {
    const candidate = recovery();
    const action = props.recover;
    if (!candidate || !action || locked() || !connections().some((item) =>
      connectionKey(item) === connectionKey(candidate.connection))) return;
    setRecovery(undefined);
    setError("");
    setStatus("");
    setOpening(connectionKey(candidate.connection));
    try {
      await action(candidate.connection, candidate.ticket);
      rememberLastOpened(connectionKey(candidate.connection));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ブラウザを開き直せませんでした。");
    } finally {
      setOpening(undefined);
    }
  }

  function addConnection(input: string, title: string) {
    if (!connectionsLoaded() || locked()) return;
    setError("");
    setRecovery(undefined);
    try {
      const next = connections();
      if (next.length >= 32) throw new Error("接続先は32件まで保存できます。");
      const connection = newWebConnection(next, input, title);
      if (save([...next, connection])) {
        setUrl("");
        setName("");
        if (setupDetails) setupDetails.open = false;
        void open(connection);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "接続先を確認してください。");
    }
  }

  function requestClear(connection: WebConnection, button: HTMLButtonElement) {
    if (locked()) return;
    setError("");
    setStatus("");
    setRecovery(undefined);
    clearButton = button;
    setClearCandidate(connection);
    queueMicrotask(() => clearCancel?.focus());
  }

  function closeClearConfirmation() {
    setClearCandidate(undefined);
    setError("");
    const previous = clearButton;
    clearButton = undefined;
    queueMicrotask(() => previous?.focus());
  }

  async function clearData() {
    const target = clearCandidate();
    const clear = props.clearData;
    if (!target || !clear || busy()) return;
    setClearing(true);
    setError("");
    setStatus("");
    setRecovery(undefined);
    try {
      await clear(target);
      if (lastOpened() === connectionKey(target)) rememberLastOpened();
      closeClearConfirmation();
      setStatus(`${target.name}のサイトデータを消去しました。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存データを消去できませんでした。");
    } finally {
      setClearing(false);
      if (clearCandidate()) clearCancel?.focus();
    }
  }

  async function answer(prompt: PendingPermission, decision: PermissionAnswer) {
    const prompts = props.permissionPrompts;
    if (!prompts || answering() !== undefined) return;
    const revision = ++permissionRevision;
    setAnswering(`${prompt.profile}:${prompt.promptId}`);
    setError("");
    try {
      const list = await prompts.answer(prompt, decision);
      if (revision === permissionRevision) setPendingPermissions(list);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "許可設定を登録できませんでした。");
    } finally {
      setAnswering(undefined);
    }
  }

  function connectionNameOf(prompt: PendingPermission): string {
    return connections().find((item) => item.profile === prompt.profile)?.name ??
      "この接続先";
  }

  function originHost(origin: string): string {
    try {
      return new URL(origin).host;
    } catch {
      return origin;
    }
  }

  const managementAction = () => (
    <button class="web-manage" id="connection-management-toggle" type="button" disabled={locked()}
      ref={(element) => { managementButton = element; }} onClick={() => showManagement(true)}>
      ログイン先を管理
    </button>
  );

  return (
    <main class="web-home" classList={{
      "web-landing": connectionsLoaded(),
      "web-sign-in": firstSignIn(),
      "web-single-sign-in": singleSignIn(),
      "web-managing": managing(),
    }}>
      <Show when={managing()} fallback={
        <header class="web-heading">
          <img class="web-mark" src="/brand/takosumi.png" width="64" height="64" alt="" />
          <h1>Takosumi</h1>
        </header>
      }>
        <header class="web-management-heading">
          <button class="web-sign-in-back" type="button" disabled={locked()} onClick={() => showManagement(false)}>
            戻る
          </button>
          <h1 tabIndex={-1} ref={(element) => { managementHeading = element; }}>ログイン先</h1>
        </header>
      </Show>
      <section class="web-entry" aria-label="ログイン先">
        <Show when={props.installHandoff}>{(incoming) => (
          <Show when={incoming().ok ? incoming() : undefined} fallback={
            <section class="web-handoff" role="alert" aria-label="インストール要求のエラー">
              <h2>インストール要求を開けません</h2>
              <p class="web-note">
                リンクの形式を確認できませんでした。信頼できるアプリからもう一度開いてください。
              </p>
              <div class="web-handoff-actions">
                <button type="button" class="web-secondary" disabled={locked()}
                  onClick={() => props.dismissInstallHandoff?.(incoming())}>
                  閉じる
                </button>
              </div>
            </section>
          }>{(valid) => {
            const handoff = () => (valid() as Extract<ParsedInstallHandoffDeepLink, { readonly ok: true }>).handoff;
            const hostCheck = createMemo(() => {
              try {
                return { ok: true as const, origin: webHomeInstallHostOrigin(handoff()) };
              } catch (cause) {
                return {
                  ok: false as const,
                  message: cause instanceof Error ? cause.message : "安全な https の Takosumi ホストを指定してください。",
                };
              }
            });
            const matching = createMemo(() => {
              const check = hostCheck();
              if (!check.ok) return [] as readonly WebConnection[];
              return check.origin
                ? connections().filter((item) => item.origin === check.origin)
                : connections();
            });
            const selectedConnection = createMemo(() => {
              const list = matching();
              if (!list.length) return undefined;
              const chosen = selectedHandoffKey();
              return list.find((item) => connectionKey(item) === chosen)
                ?? list.find((item) => connectionKey(item) === lastOpened())
                ?? list[0];
            });
            const createOrigin = createMemo(() => {
              const check = hostCheck();
              if (!check.ok) return undefined;
              return check.origin ?? OFFICIAL_TAKOSUMI_ORIGIN;
            });
            const productLabel = createMemo(() => installHandoffProductLabel(handoff()));
            return (
              <section class="web-handoff" aria-label="アプリのインストール要求">
                <h2>アプリのインストール要求</h2>
                <p class="web-note">
                  内容を確認してからインストール画面を開いてください。自動ではインストールされません。
                </p>
                <dl class="web-handoff-facts">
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
                  <dd>
                    {hostCheck().ok
                      ? ((hostCheck() as { readonly ok: true; readonly origin?: string }).origin
                        ?? selectedConnection()?.origin
                        ?? OFFICIAL_TAKOSUMI_ORIGIN)
                      : handoff().targetHostUrl}
                  </dd>
                </dl>
                <Show when={hostCheck().ok} fallback={
                  <p class="web-error" role="alert">
                    {(hostCheck() as { readonly ok: false; readonly message: string }).message}
                  </p>
                }>
                  <Show when={matching().length > 1}>
                    <label for="handoff-connection-select">インストール先の接続先</label>
                    <select id="handoff-connection-select" class="web-handoff-select"
                      value={selectedConnection() ? connectionKey(selectedConnection()!) : ""}
                      disabled={locked()}
                      onChange={(event) => setSelectedHandoffKey(event.currentTarget.value)}>
                      <For each={matching()}>{(item) => (
                        <option value={connectionKey(item)}>
                          {item.name}（{originHost(item.origin)}）
                        </option>
                      )}</For>
                    </select>
                  </Show>
                  <Show when={!matching().length && createOrigin()}>{(origin) => (
                    <Show when={connectionsLoaded() && connections().length < 32} fallback={
                      <p class="web-error" role="alert">
                        新しい接続先を保存できないため、インストール画面を開けません。
                      </p>
                    }>
                      <p class="web-note">
                        {originHost(origin())} はまだ保存されていません。新しいログイン領域を作成してインストール画面を開きます。
                      </p>
                    </Show>
                  )}</Show>
                </Show>
                <div class="web-handoff-actions">
                  <Show when={hostCheck().ok && selectedConnection()}>{(target) => (
                    <button type="button" class="web-primary" disabled={locked()}
                      onClick={() => void openInstallHandoff(target(), handoff(), incoming())}>
                      {opening() === connectionKey(target()) ? "開いています…" : "インストール画面を開く"}
                    </button>
                  )}</Show>
                  <Show when={hostCheck().ok && !matching().length && createOrigin() &&
                    connectionsLoaded() && connections().length < 32}>
                    <button type="button" class="web-primary" disabled={locked()}
                      onClick={() => addAndOpenInstallHandoff(createOrigin()!, handoff(), incoming())}>
                      {originHost(createOrigin()!)}を追加して開く
                    </button>
                  </Show>
                  <button type="button" class="web-primary web-secondary" disabled={locked()}
                    onClick={() => props.dismissInstallHandoff?.(incoming())}>
                    キャンセル
                  </button>
                </div>
              </section>
            );
          }}</Show>
        )}</Show>
        <Show when={firstSignIn()}>
          <button class="web-primary" type="button" disabled={locked()}
            ref={(element) => { loginButton = element; }} onClick={() => addConnection(OFFICIAL_TAKOSUMI_ORIGIN, "Takosumi")}>
            ログイン
          </button>
        </Show>
        <Show when={connectionsLoaded()}>
          <details class="web-setup" id="connection-setup" hidden={connections().length > 0 && !managing()}
            ref={(element) => { setupDetails = element; }}
            onToggle={(event) => {
              if (event.currentTarget.open && firstSignIn()) alternateHeading?.focus();
            }}>
            <summary>{connections().length ? "ログイン先を追加" : "別のTakosumiでログイン"}</summary>
            <Show when={firstSignIn()}>
              <button class="web-sign-in-back" type="button" disabled={locked()} onClick={closeAlternateSignIn}>
                戻る
              </button>
              <h1 class="web-alternate-title" tabIndex={-1} ref={(element) => { alternateHeading = element; }}>
                別のTakosumiでログイン
              </h1>
            </Show>
            <form onSubmit={(event) => { event.preventDefault(); addConnection(url(), name()); }}>
              <label for="connection-url">TakosumiのURL</label>
              <input id="connection-url" type="url" required autocomplete="url"
                placeholder="https://takosumi.example.com" value={url()} disabled={locked()}
                onInput={(event) => setUrl(event.currentTarget.value)} />
              <label for="connection-name">名前 <span>（任意）</span></label>
              <input id="connection-name" type="text" maxlength={80} value={name()}
                placeholder="自分のTakosumi" disabled={locked()}
                onInput={(event) => setName(event.currentTarget.value)} />
              <button class="web-primary" classList={{ "web-secondary": !firstSignIn() }} type="submit" disabled={locked()}
                ref={() => observe("save_element")}>保存して開く</button>
            </form>
            <Show when={firstSignIn() && props.appHomeHref}>
              <a class="web-app-home-link" href={props.appHomeHref} onClick={(event) => {
                event.preventDefault();
                location.replace(props.appHomeHref!);
              }}>アプリのホームを試す</a>
            </Show>
            <Show when={props.allowLegacyMobile}>
              <details class="web-legacy">
                <summary>以前のモバイル版</summary>
                <p class="web-note">この端末に保存した以前のログインは、旧モバイル画面で利用できます。</p>
                <a href="?web-client=0" onClick={(event) => {
                  event.preventDefault();
                  location.replace("?web-client=0");
                }}>保存済みログインを開く</a>
              </details>
            </Show>
          </details>
        </Show>
        <Show when={managing() && props.appHomeHref}>
          <a class="web-app-home-link" href={props.appHomeHref} onClick={(event) => {
            event.preventDefault();
            location.replace(props.appHomeHref!);
          }}>アプリのホームを試す</a>
        </Show>
        <Show when={connectionsLoaded() && connections().length > 1 && !managing()}>
          {managementAction()}
        </Show>
        <Show when={!connectionsLoaded()}>
          <div class="web-preference-recovery">
            <p class="web-error" role="alert">ログイン先の保存内容をすべて読み込めませんでした。</p>
            <Show when={connections().length > 0}>
              <p class="web-note">読み込めたログイン先は開けます。</p>
            </Show>
            <button type="button" class="web-manage" disabled={locked()} onClick={reloadConnections}>再試行</button>
          </div>
        </Show>
        <Show when={connections().length}>
          <ul class="web-connections">
            <For each={connections()}>{(connection) => (
              <li>
                <button class="web-connection" type="button" disabled={locked()}
                  classList={{ "web-recent": lastOpened() === connectionKey(connection) }}
                  onClick={() => void open(connection)}>
                  <strong classList={{ "web-sr-only": singleSignIn() && connection.name === "Takosumi" &&
                    connection.origin === OFFICIAL_TAKOSUMI_ORIGIN }}>{connection.name}</strong>
                  <span classList={{ "web-sr-only": singleSignIn() && connection.origin === OFFICIAL_TAKOSUMI_ORIGIN }}>
                    {connection.origin}
                  </span>
                  <small classList={{ "web-sr-only": !singleSignIn() && opening() !== connectionKey(connection) &&
                    lastOpened() !== connectionKey(connection) }}>
                    {opening() === connectionKey(connection) ? "開いています…" :
                      singleSignIn() ? "続ける" : lastOpened() === connectionKey(connection) ? "前の画面へ戻る" : "開く"}
                  </small>
                </button>
                <Show when={managing()}>
                  <details class="web-settings">
                    <summary aria-label={`${connection.name}の設定`}>設定</summary>
                    <button class="web-remove" type="button" disabled={locked()}
                      aria-label={`${connection.name}を接続先から外す`}
                      onClick={() => {
                        setError("");
                        setRecovery(undefined);
                        const key = connectionKey(connection);
                        if (!save(connections().filter((item) => connectionKey(item) !== key))) return;
                        if (lastOpened() === key) rememberLastOpened();
                        if (!connections().length) showManagement(false);
                        else queueMicrotask(() => managementHeading?.focus());
                      }}>
                      接続先から外す
                    </button>
                    <Show when={props.clearData && connection.profile !== "shared"}>
                      <button class="web-remove" type="button" disabled={locked()}
                        onClick={(event) => requestClear(connection, event.currentTarget)}>
                        保存データを消去…
                      </button>
                    </Show>
                    <p class="web-note">接続先を外してもログインは残ります。</p>
                  </details>
                </Show>
                <Show when={clearCandidate() && connectionKey(clearCandidate()!) === connectionKey(connection)}>
                  <section class="web-clear" aria-label={`${connection.name}の保存データ消去の確認`}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && !busy()) {
                        event.preventDefault();
                        closeClearConfirmation();
                      }
                    }}>
                    <h3>{connection.name}の保存データを消去しますか？</h3>
                    <p>この接続先で開いたサイトからログアウトし、Cookie・サイト内の保存内容を消去します。前の画面への復帰も初期化します。接続先の設定は残ります。</p>
                    <p>先にこの接続先の画面をすべて閉じてください。端末へ保存したファイルや、旧モバイル版のログインは対象外です。</p>
                    <button type="button" disabled={busy()}
                      ref={(element) => { clearCancel = element; }} onClick={closeClearConfirmation}>キャンセル</button>
                    <button type="button" disabled={busy()} onClick={() => void clearData()}>
                      {clearing() ? "消去しています…" : "保存データを消去"}
                    </button>
                  </section>
                </Show>
              </li>
            )}</For>
          </ul>
        </Show>
        <Show when={singleSignIn()}>
          {managementAction()}
        </Show>
      </section>
      <Show when={pendingPermissions().length}>
        <section aria-labelledby="permissions-heading">
          <h2 id="permissions-heading">アクセスの許可</h2>
          <For each={pendingPermissions()}>{(prompt) => (
            <section class="web-clear"
              aria-label={`${originHost(prompt.origin)}からのアクセスの要求`}>
              <h3>{originHost(prompt.origin)}が{permissionLabels(prompt.permissions, prompt.kind).join("・")}を求めています</h3>
              <p>接続先「{connectionNameOf(prompt)}」で開いているサイトだけに適用されます。</p>
              <button type="button" disabled={answering() !== undefined}
                onClick={() => void answer(prompt, "deny")}>許可しない</button>
              <button type="button" disabled={answering() !== undefined}
                onClick={() => void answer(prompt, "allow")}>
                {answering() === `${prompt.profile}:${prompt.promptId}`
                  ? "登録しています…" : "許可する"}
              </button>
            </section>
          )}</For>
        </section>
      </Show>
      <Show when={error()}><p class="web-error" role="alert">{error()}</p></Show>
      <Show when={props.recover && recovery()}>{(candidate) => (
        <section aria-label="ブラウザの復帰">
          <p class="web-note">{candidate().connection.name}を開き直します。保存データは消去しません。
            直前の未保存の変更は戻らない場合があります。</p>
          <button type="button" disabled={locked()} onClick={() => void recover()}>
            保存データを保持して開き直す
          </button>
          <button type="button" disabled={locked()} onClick={() => setRecovery(undefined)}>今は開き直さない</button>
        </section>
      )}</Show>
      <Show when={status()}><p class="web-note" role="status">{status()}</p></Show>
    </main>
  );
}
