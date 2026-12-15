import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createTauriRoutedFetch,
  createTauriSafeFetch,
  installTauriSafeGlobalFetch,
  type NativeBridge,
} from "@takosjp/mobile-kit";
import installCases from "../src-tauri/plugins/app-screen/web-home-install-cases.json";
import {
  markInstallHandoffHandled,
  parseInstallHandoffDeepLink,
  subscribeWebHomeInstallHandoff,
  withInstallHandoffDeepLinks,
  type ParsedInstallHandoffDeepLink,
} from "../src/install-handoff.ts";
import { isRememberableAppScreenUrl } from "../src/url-policy.ts";
import {
  OFFICIAL_TAKOSUMI_ORIGIN,
  newWebConnection,
  webHomeInstallHostOrigin,
  webHomeInstallRequest,
  webHomeRequest,
  type WebConnection,
} from "../src/web-connections.ts";
import { openWebConnection } from "../src/web-profile-recovery.ts";

const WORK_PROFILE = "11111111-1111-4111-8111-111111111111";
const SELF_PROFILE = "22222222-2222-4222-8222-222222222222";

const OFFICIAL_CONN: WebConnection = {
  origin: OFFICIAL_TAKOSUMI_ORIGIN,
  name: "Takosumi",
  profile: WORK_PROFILE,
};

const SELF_CONN: WebConnection = {
  origin: "https://self.example",
  name: "Self",
  profile: SELF_PROFILE,
};

test("shared web-home-install-cases.json matches TypeScript install handoff validation", () => {
  expect(installCases.cases.length).toBeGreaterThan(25);
  for (const item of installCases.cases) {
    const parsed = parseInstallHandoffDeepLink(item.url);
    if (item.valid) {
      expect(parsed?.ok).toBe(true);
      if (!parsed?.ok) throw new Error(`expected valid: ${item.url}`);
      const origin = new URL(item.url).origin;
      const req = webHomeInstallRequest(
        { origin, name: "Host", profile: WORK_PROFILE },
        parsed.handoff,
      );
      expect(req.webHome).toBe(true);
      expect(req.resume).toBe(false);
      expect(req.key).toBe(`web-home:${WORK_PROFILE}:${origin}`);
      expect(req.url.startsWith(`${origin}/install?`)).toBe(true);
    } else if (parsed?.ok) {
      // Incoming `/install/?...` is canonicalized by mobile-kit to `/install?...`,
      // whereas native IPC (and webHomeInstallRequest) refuses raw non-canonical paths
      // and shell hosts like `https://ipc.localhost`.
      const rawPath = new URL(item.url).pathname;
      if (rawPath === "/install/") {
        expect(parsed.handoff.installPath.startsWith("/install?")).toBe(true);
        expect(() =>
          webHomeInstallRequest(
            { origin: new URL(item.url).origin, name: "Host", profile: WORK_PROFILE },
            { ...parsed.handoff, installPath: `/install/${new URL(item.url).search}` },
          ),
        ).toThrow();
      } else {
        expect(() =>
          webHomeInstallRequest(
            { origin: new URL(item.url).origin, name: "Host", profile: WORK_PROFILE },
            parsed.handoff,
          ),
        ).toThrow();
      }
    }
  }
});

test("subscribeWebHomeInstallHandoff handles HTTPS /install, takosumi://install, malformed links, dedupe, and re-taps", async () => {
  const httpsInstall =
    "https://app.takosumi.com/install?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git&product=yurucommu&return_uri=yurucommu%3A%2F%2Fconnect&handoff_nonce=abcdefghijklmnop1234";
  const customInstall =
    "takosumi://install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurumeet.git&product=yurumeet&return_uri=yurume%3A%2F%2Fconnect";
  const malformedInstall =
    "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git&extra=forged";

  let listener: ((urls: readonly string[]) => void) | undefined;
  let pending: ParsedInstallHandoffDeepLink | undefined;
  const received: ParsedInstallHandoffDeepLink[] = [];

  const dispose = await subscribeWebHomeInstallHandoff(
    {
      async getCurrent() {
        return ["takosumi://app?url=https%3A%2F%2Fignored.example", httpsInstall];
      },
      async onOpenUrl(handler) {
        listener = handler;
        return () => {
          listener = undefined;
        };
      },
    },
    (result) => {
      pending = result;
      received.push(result);
    },
    { isPending: () => pending !== undefined },
  );

  expect(received).toHaveLength(1);
  expect(received[0]!.ok).toBe(true);
  if (received[0]!.ok) {
    expect(received[0]!.handoff.targetHostUrl).toBe("https://app.takosumi.com");
    expect(received[0]!.handoff.returnUri).toBe("yurucommu://connect");
  }

  // Same link arriving while still pending is deduplicated.
  listener?.([httpsInstall]);
  expect(received).toHaveLength(1);

  // Dismissing allows the same link to be confirmed again on a later tap.
  pending = undefined;
  listener?.([httpsInstall]);
  expect(received).toHaveLength(2);

  // Non-install URLs are ignored cleanly.
  listener?.(["https://app.takosumi.com/apps", "takosumi://connect?host_url=https%3A%2F%2Fapp.takosumi.com"]);
  expect(received).toHaveLength(2);

  // Host-agnostic takosumi://install arrives cleanly.
  listener?.([customInstall]);
  expect(received).toHaveLength(3);
  expect(received[2]!.ok).toBe(true);
  if (received[2]!.ok) {
    expect(received[2]!.handoff.targetHostUrl).toBeUndefined();
    expect(received[2]!.handoff.source).toBe("git::https://github.com/takos-inc/yurumeet.git");
  }

  // Malformed /install link is surfaced as an explicit rejection, never dropped into normal routing.
  listener?.([malformedInstall]);
  expect(received).toHaveLength(4);
  expect(received[3]!.ok).toBe(false);

  dispose();
  listener?.([customInstall]);
  expect(received).toHaveLength(4);
});

test("subscribeWebHomeInstallHandoff degrades gracefully when deep-link APIs throw", async () => {
  const received: ParsedInstallHandoffDeepLink[] = [];
  const dispose = await subscribeWebHomeInstallHandoff(
    {
      async getCurrent() {
        throw new Error("unavailable");
      },
      async onOpenUrl() {
        throw new Error("unavailable");
      },
    },
    (result) => received.push(result),
  );
  expect(received).toHaveLength(0);
  dispose();
});

test("webHomeInstallRequest and openWebConnection preserve / default, open matching connection, support new isolated connection, and refuse host mismatch or non-install paths", async () => {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return undefined as T;
  };

  // Normal open preserves root `/` and `resume: true`.
  await openWebConnection(OFFICIAL_CONN, invoke);
  expect(calls[0]!.args).toEqual({ payload: webHomeRequest(OFFICIAL_CONN) });
  expect((calls[0]!.args!.payload as { url: string; resume: boolean }).url).toBe("https://app.takosumi.com/");
  expect((calls[0]!.args!.payload as { resume: boolean }).resume).toBe(true);

  // Confirmed HTTPS /install opens on matching saved connection with `resume: false`.
  const parsedOfficial = parseInstallHandoffDeepLink(
    "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git&product=yurucommu&return_uri=yurucommu%3A%2F%2Fconnect",
  );
  if (!parsedOfficial?.ok) throw new Error("expected valid handoff");
  await openWebConnection(OFFICIAL_CONN, invoke, parsedOfficial.handoff);
  expect(calls[1]!.command).toBe("plugin:app-screen|open");
  expect(calls[1]!.args).toEqual({
    payload: {
      key: `web-home:${WORK_PROFILE}:https://app.takosumi.com`,
      url: "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git&product=yurucommu&return_uri=yurucommu%3A%2F%2Fconnect",
      title: "Takosumi",
      profile: WORK_PROFILE,
      scope: `web-home:${WORK_PROFILE}:https://app.takosumi.com`,
      resume: false,
      webHome: true,
    },
  });

  // Host-mismatch is strictly refused and never invokes native open.
  await expect(openWebConnection(SELF_CONN, invoke, parsedOfficial.handoff)).rejects.toThrow(
    "https://app.takosumi.com",
  );
  expect(calls).toHaveLength(2);

  // Host-agnostic takosumi://install can target a chosen saved connection (including self-hosted).
  const parsedAgnostic = parseInstallHandoffDeepLink(
    "takosumi://install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Ftakos.git&product=takos&return_uri=takos%3A%2F%2Fconnect",
  );
  if (!parsedAgnostic?.ok) throw new Error("expected valid agnostic handoff");
  expect(webHomeInstallHostOrigin(parsedAgnostic.handoff)).toBeUndefined();
  await openWebConnection(SELF_CONN, invoke, parsedAgnostic.handoff);
  expect((calls[2]!.args!.payload as { url: string; profile: string }).url).toBe(
    "https://self.example/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Ftakos.git&product=takos&return_uri=takos%3A%2F%2Fconnect",
  );
  expect((calls[2]!.args!.payload as { profile: string }).profile).toBe(SELF_PROFILE);

  // 1-tap new connection creation generates a fresh isolated UUID profile for targetHostUrl.
  const created = newWebConnection([SELF_CONN], parsedOfficial.handoff.targetHostUrl!, "Takosumi");
  expect(created.origin).toBe("https://app.takosumi.com");
  expect(created.profile).not.toBe(SELF_PROFILE);
  expect(created.profile).toMatch(/^[0-9a-f-]{36}$/);
  const createdReq = webHomeInstallRequest(created, parsedOfficial.handoff);
  expect(createdReq.key).toBe(`web-home:${created.profile}:https://app.takosumi.com`);
  expect(createdReq.resume).toBe(false);

  // Tampered / non-install paths are always refused.
  expect(() =>
    webHomeInstallRequest(OFFICIAL_CONN, {
      ...parsedOfficial.handoff,
      installPath: "/new?source=yurucommu",
    }),
  ).toThrow();
  expect(() =>
    webHomeInstallRequest(OFFICIAL_CONN, {
      ...parsedOfficial.handoff,
      installPath: "/install?source=yurucommu&extra=1",
    }),
  ).toThrow();
  expect(() =>
    webHomeInstallHostOrigin({
      ...parsedOfficial.handoff,
      targetHostUrl: "https://localhost:8443",
    }),
  ).toThrow();
});

test("createTauriSafeFetch enforces maxRedirections: 0 for redirect error and manual while allowing 304", async () => {
  const seen: Array<{ redirect?: RequestRedirect; maxRedirections?: number }> = [];
  const fakeFetch = async (
    _input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1] & { maxRedirections?: number },
  ) => {
    seen.push({ redirect: init?.redirect, maxRedirections: init?.maxRedirections });
    return new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
  };
  const guarded = createTauriSafeFetch(fakeFetch);

  const manual = await guarded("https://app.takosumi.com/", { redirect: "manual" });
  expect(manual.status).toBe(302);
  expect(seen[0]!.maxRedirections).toBe(0);

  await expect(guarded("https://app.takosumi.com/", { redirect: "error" })).rejects.toThrow(TypeError);
  expect(seen[1]!.maxRedirections).toBe(0);

  await guarded("https://app.takosumi.com/");
  expect(seen[2]!.maxRedirections).toBeUndefined();

  // 304 Not Modified is not a redirect and must pass even with redirect: "error".
  const notModified = createTauriSafeFetch(async () => new Response(null, { status: 304 }));
  expect((await notModified("https://app.takosumi.com/", { redirect: "error" })).status).toBe(304);
});

test("createTauriRoutedFetch and installTauriSafeGlobalFetch bypass Tauri internal IPC/shell/same-origin URLs without recursion", async () => {
  const webviewCalls: Array<{ url: string }> = [];
  const tauriCalls: Array<{ url: string; maxRedirections?: number }> = [];
  const originalFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    webviewCalls.push({ url });
    return new Response("webview", { status: 200 });
  };
  const rawTauriFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit & { maxRedirections?: number },
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    tauriCalls.push({ url, maxRedirections: init?.maxRedirections });
    return new Response("tauri", { status: 200 });
  };

  const wrapped = createTauriRoutedFetch(rawTauriFetch, {
    nativeFetch: originalFetch,
    baseHref: "http://localhost:1450/",
  });
  const internalInputs: Array<RequestInfo | URL> = [
    "ipc://localhost/plugin:http%7Cfetch",
    "http://ipc.localhost/plugin:http%7Cfetch",
    "https://ipc.localhost/plugin:http%7Cfetch",
    "tauri://localhost/index.html",
    "https://tauri.localhost/index.html",
    "asset://localhost/icon.png",
    "https://asset.localhost/icon.png",
    "blob:tauri://localhost/1234",
    "data:text/plain;base64,aGk=",
    "/assets/app.js",
    "http://localhost:1450/api/dev-health",
    new Request("ipc://localhost/plugin:store%7Cload"),
    new URL("https://ipc.localhost/plugin:os%7Cplatform"),
  ];
  for (const input of internalInputs) {
    const res = await wrapped(input);
    expect(await res.text()).toBe("webview");
  }
  expect(webviewCalls).toHaveLength(internalInputs.length);
  expect(tauriCalls).toHaveLength(0);

  // External HTTP/HTTPS requests go through createTauriSafeFetch with redirect protection.
  const external = await wrapped("https://app.takosumi.com/.well-known/openid-configuration", {
    redirect: "error",
  });
  expect(await external.text()).toBe("tauri");
  expect(tauriCalls).toEqual([
    { url: "https://app.takosumi.com/.well-known/openid-configuration", maxRedirections: 0 },
  ]);

  // Relative URLs on custom tauri://localhost origin stay on WebView fetch, while external HTTPS uses tauriFetch.
  const tauriSchemeFetch = createTauriRoutedFetch(rawTauriFetch, {
    nativeFetch: originalFetch,
    baseHref: "tauri://localhost/",
  });
  expect(await (await tauriSchemeFetch("/assets/main.js")).text()).toBe("webview");
  expect(await (await tauriSchemeFetch("https://app.takosumi.com/api/health")).text()).toBe("tauri");

  // Re-installing never nests wrappers around an already-wrapped globalThis.fetch, preserves globalThis binding, and restores cleanly.
  const savedFetch = globalThis.fetch;
  let originalCount = 0;
  let boundToGlobal = false;
  try {
    const baseFetch = (async function (this: unknown) {
      originalCount += 1;
      boundToGlobal = this === globalThis;
      return new Response("base", { status: 200 });
    }) as unknown as typeof fetch;
    globalThis.fetch = baseFetch;
    const first = installTauriSafeGlobalFetch(rawTauriFetch, { baseHref: "tauri://localhost/" });
    const second = installTauriSafeGlobalFetch(rawTauriFetch, { baseHref: "tauri://localhost/" });
    expect(second.fetch).toBe(first.fetch);
    expect(await (await globalThis.fetch("ipc://localhost/plugin:http%7Cfetch")).text()).toBe("base");
    expect(originalCount).toBe(1);
    expect(boundToGlobal).toBe(true);
    expect(await (await globalThis.fetch("https://app.takosumi.com/api/health", { redirect: "error" })).text()).toBe("tauri");
    second.restore();
    expect(globalThis.fetch).toBe(baseFetch);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("subscribeWebHomeInstallHandoff preserves undismissed handoff across client switch, suppresses dismissed getCurrent even after port normalization, and surfaces repeat live taps", async () => {
  const rawWithPort = "https://app.takosumi.com:443/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git";
  const normalizedUrl = "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git";
  const store = new Map<string, string>();
  const sharedSessionStorage: Pick<Storage, "getItem" | "setItem"> = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value); },
  };
  let listener: ((urls: readonly string[]) => void) | undefined;
  let pending: ParsedInstallHandoffDeepLink | undefined;
  const delivered: ParsedInstallHandoffDeepLink[] = [];
  const repeated: ParsedInstallHandoffDeepLink[] = [];

  const firstDispose = await subscribeWebHomeInstallHandoff(
    {
      getCurrent: async () => [rawWithPort],
      async onOpenUrl(handler) {
        listener = handler;
        return () => { listener = undefined; };
      },
    },
    (result) => {
      pending = result;
      delivered.push(result);
    },
    {
      isPending: () => pending !== undefined,
      onRepeatLiveHandoff: (result) => repeated.push(result),
      sessionStorage: sharedSessionStorage,
    },
  );
  expect(delivered).toHaveLength(1);
  // Tapping the identical link again (even normalized) while pending triggers onRepeatLiveHandoff without replacing pending.
  listener?.([normalizedUrl]);
  expect(delivered).toHaveLength(1);
  expect(repeated).toHaveLength(1);
  firstDispose();

  // Switching clients BEFORE dismissing/confirming preserves the still-pending handoff.
  const whileUndismissed: ParsedInstallHandoffDeepLink[] = [];
  const undismissedDispose = await subscribeWebHomeInstallHandoff(
    {
      getCurrent: async () => [normalizedUrl],
      async onOpenUrl(handler) {
        listener = handler;
        return () => { listener = undefined; };
      },
    },
    (result) => whileUndismissed.push(result),
    { isPending: () => false, sessionStorage: sharedSessionStorage },
  );
  expect(whileUndismissed).toHaveLength(1);
  undismissedDispose();

  // Dismissing records canonical URL; reloading after client switch suppresses the normalized getCurrent snapshot.
  markInstallHandoffHandled(rawWithPort, sharedSessionStorage);
  pending = undefined;
  const afterReload: ParsedInstallHandoffDeepLink[] = [];
  const secondDispose = await subscribeWebHomeInstallHandoff(
    {
      getCurrent: async () => [normalizedUrl],
      async onOpenUrl(handler) {
        listener = handler;
        return () => { listener = undefined; };
      },
    },
    (result) => afterReload.push(result),
    { isPending: () => false, sessionStorage: sharedSessionStorage },
  );
  expect(afterReload).toHaveLength(0);
  // A fresh live tap of the same URL still delivers after reload.
  listener?.([normalizedUrl]);
  expect(afterReload).toHaveLength(1);
  secondDispose();
});

test("withInstallHandoffDeepLinks ignores stale getLaunchPayload snapshot after a newer live install handoff", async () => {
  const staleUrl = "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fstale-app.git";
  const newerUrl = "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fnewer-app.git";
  const currentGate = Promise.withResolvers<string | undefined>();
  let liveHandler: ((payload: string) => void) | undefined;
  const received: string[] = [];

  const wrapped = withInstallHandoffDeepLinks(
    {
      capabilities: {} as NativeBridge["capabilities"],
      getLaunchPayload: () => currentGate.promise,
      onLaunchPayload: async (handler) => {
        liveHandler = handler;
        return () => { liveHandler = undefined; };
      },
      openExternalUrl: async () => {},
    },
    (result) => {
      if (result.ok && result.handoff.source) received.push(result.handoff.source);
    },
    { sessionStorage: undefined },
  );

  await wrapped.onLaunchPayload!(() => {});
  const initialPromise = wrapped.getLaunchPayload();
  liveHandler?.(newerUrl);
  currentGate.resolve(staleUrl);
  expect(await initialPromise).toBeUndefined();
  expect(received).toEqual(["git::https://github.com/takos-inc/newer-app.git"]);
});

test("subscribeWebHomeInstallHandoff discards stale getCurrent snapshot if a live event arrives first", async () => {
  const staleUrl = "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fstale-app.git";
  const newerUrl = "https://app.takosumi.com/install?source=git%3A%3Ahttps%3A%2F%2Fgithub.com%2Ftakos-inc%2Fnewer-app.git";
  const currentGate = Promise.withResolvers<readonly string[]>();
  let listener: ((urls: readonly string[]) => void) | undefined;
  const delivered: Array<{ source?: string; fromCurrent: boolean }> = [];

  const subPromise = subscribeWebHomeInstallHandoff(
    {
      getCurrent: () => currentGate.promise,
      async onOpenUrl(handler) {
        listener = handler;
        return () => { listener = undefined; };
      },
    },
    (result, meta) => {
      delivered.push({
        source: result.ok ? result.handoff.source : undefined,
        fromCurrent: meta.fromCurrent,
      });
    },
    { sessionStorage: undefined },
  );
  // Wait a microtask so onOpenUrl is subscribed while getCurrent() is still pending.
  await Promise.resolve();
  listener?.([newerUrl]);
  currentGate.resolve([staleUrl]);
  const dispose = await subPromise;
  dispose();

  expect(delivered).toEqual([{ source: "git::https://github.com/takos-inc/newer-app.git", fromCurrent: false }]);
});

test("WebHome resume eligibility excludes one-shot /install and redirected /new handoff routes", () => {
  expect(isRememberableAppScreenUrl("https://app.takosumi.com/install?source=yurucommu", "https://app.takosumi.com", true)).toBe(false);
  expect(isRememberableAppScreenUrl("https://app.takosumi.com/install", "https://app.takosumi.com", true)).toBe(false);
  expect(isRememberableAppScreenUrl("https://app.takosumi.com/new?source=yurucommu", "https://app.takosumi.com", true)).toBe(false);
  expect(isRememberableAppScreenUrl("https://app.takosumi.com/new?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git&return_uri=yurucommu%3A%2F%2Fconnect&handoff_nonce=abcdefghijklmnop1234", "https://app.takosumi.com", true)).toBe(false);
  expect(isRememberableAppScreenUrl("https://app.takosumi.com/any?handoff_nonce=abcdefghijklmnop1234", "https://app.takosumi.com", true)).toBe(false);
  expect(isRememberableAppScreenUrl("https://app.takosumi.com/any?return_uri=yurucommu%3A%2F%2Fconnect", "https://app.takosumi.com", true)).toBe(false);
  expect(isRememberableAppScreenUrl("https://notes.example/new", "https://app.takosumi.com", true)).toBe(true);
  expect(isRememberableAppScreenUrl("https://app.takosumi.com/apps/yurucommu", "https://app.takosumi.com", true)).toBe(true);
});

test("release/mobile-release-evidence.example.json stays honestly not-run and passes validator when documented placeholders are filled", async () => {
  const validatorPath = "../../mobile-kit/scripts/mobile-release-evidence-validation.mjs";
  const { validateMobileReleaseEvidence } = (await import(validatorPath)) as {
    validateMobileReleaseEvidence: (input: {
      evidence: unknown;
      product: string;
      productName: string;
      bundleId: string;
      releaseVersion: string;
    }) => { valid: boolean; issues: unknown[] };
  };
  const raw = readFileSync(
    join(import.meta.dir, "..", "release", "mobile-release-evidence.example.json"),
    "utf8",
  );
  const example = JSON.parse(raw);
  // Untouched example must fail (honestly not-run, zero digests, false review flags).
  const initial = validateMobileReleaseEvidence({
    evidence: example,
    product: "takosumi",
    productName: "Takosumi",
    bundleId: "com.takosumi",
    releaseVersion: "0.1.0",
  });
  expect(initial.valid).toBe(false);

  // Filling the documented placeholders yields 0 validator failures.
  const digest = `sha256:${"a".repeat(64)}`;
  const filled = JSON.parse(
    raw
      .replaceAll('"not-run"', '"passed"')
      .replaceAll(`"sha256:${"0".repeat(64)}"`, `"${digest}"`),
  );
  filled.signing.android.playAppSigning = true;
  filled.store.appStore.listingReviewed = true;
  filled.store.appStore.privacyNutritionReviewed = true;
  filled.store.googlePlay.listingReviewed = true;
  filled.store.googlePlay.dataSafetyReviewed = true;

  const checked = validateMobileReleaseEvidence({
    evidence: filled,
    product: "takosumi",
    productName: "Takosumi",
    bundleId: "com.takosumi",
    releaseVersion: "0.1.0",
  });
  expect(checked.issues).toEqual([]);
  expect(checked.valid).toBe(true);
});

test("iOS App Icons are opaque RGB (colorType=2) and minimumSystemVersion is explicitly configured", () => {
  const iosIconsDir = join(import.meta.dir, "..", "src-tauri", "icons", "ios");
  const files = readdirSync(iosIconsDir).filter((name) => name.endsWith(".png"));
  expect(files.length).toBeGreaterThanOrEqual(18);
  for (const name of files) {
    const bytes = readFileSync(join(iosIconsDir, name));
    expect(bytes[25]).toBe(2);
    expect(bytes.includes(Buffer.from("tRNS"))).toBe(false);
  }
  const tauriConf = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "src-tauri", "tauri.conf.json"), "utf8"),
  ) as { bundle?: { iOS?: { minimumSystemVersion?: string } } };
  expect(tauriConf.bundle?.iOS?.minimumSystemVersion).toBe("15.4");
});
