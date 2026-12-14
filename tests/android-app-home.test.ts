import { expect, test } from "bun:test";
import {
  beginMobileOidcSignIn,
  completeMobileOidcSignIn,
  parseMobileConnectInput,
  type NativeBridge,
} from "@takosjp/mobile-kit";
import { androidAppHomeBridge, androidAppHomeScreens } from "../src/android-app-home.ts";
import { loadAppScreens, loadLauncherHome } from "../src/api.ts";
import { openContextFromSession } from "../src/open-routing.ts";
import { productAdapter } from "../src/product.ts";
import { memorySecureStore, memoryStore } from "./support/push-world.ts";
import { createAppScreenOpener } from "../src/app-screen-native.ts";
import type { AppScreenOpenRequest } from "../src/app-screens.ts";

const work = "a".repeat(64);
const personal = "b".repeat(64);
const sample: AppScreenOpenRequest = {
  key: "app:example:main",
  url: "https://app.example/",
  title: "Example",
  profile: "shared",
  scope: work,
  resume: true,
  accountsOrigins: ["https://app.takosumi.com"],
};

const firstProfile = "11111111-1111-4111-8111-111111111111";
const nextProfile = "22222222-2222-4222-8222-222222222222";

function retryFixture() {
  const dispatched: AppScreenOpenRequest[] = [];
  const retired: { readonly profile?: string; readonly scope: string }[] = [];
  const profiles = [firstProfile, nextProfile];
  const state = { openFails: true, retireFails: false };
  const appHome = androidAppHomeScreens({
    opener: createAppScreenOpener({
      platform: "android",
      invoke: async <T>(command: string, args?: Record<string, unknown>) => {
        expect(command).toBe("plugin:app-screen|open");
        dispatched.push(args?.payload as AppScreenOpenRequest);
        if (state.openFails) throw new Error("native open refused");
        return undefined as T;
      },
      openExternalUrl: async () => { throw new Error("Unexpected external open"); },
    }),
    activeScope: () => work,
    newProfile: () => profiles.shift()!,
    async retireProfile(payload) {
      retired.push(payload);
      if (state.retireFails) throw new Error("native retirement unconfirmed");
    },
  });
  return { appHome, dispatched, retired, state };
}

test("a first native open refusal permits retry only after compensating retirement", async () => {
  const { appHome, dispatched, retired, state } = retryFixture();
  await expect(appHome.opener.open(sample)).rejects.toThrow("native open refused");
  expect(retired).toEqual([{ profile: firstProfile, scope: work }]);
  state.openFails = false;
  await appHome.opener.open(sample);
  expect(dispatched.map(({ profile }) => profile)).toEqual([firstProfile, nextProfile]);

  // An error opening another screen cannot close this already-owned profile.
  state.openFails = true;
  await expect(appHome.opener.open({ ...sample, key: "app:other:main" })).rejects.toThrow("native open refused");
  expect(retired).toHaveLength(1);
  state.openFails = false;
  await appHome.opener.open(sample);
  expect(dispatched.at(-1)?.profile).toBe(nextProfile);
});

test("an unconfirmed first-open retirement keeps the scope blocked until it is confirmed", async () => {
  const { appHome, dispatched, retired, state } = retryFixture();
  state.retireFails = true;
  await expect(appHome.opener.open(sample)).rejects.toThrow("native open refused");
  await expect(appHome.opener.open(sample)).rejects.toThrow("アプリを閉じて");
  expect(dispatched).toHaveLength(1);
  expect(retired).toEqual([{ profile: firstProfile, scope: work }]);
  await expect(appHome.retire(work)).rejects.toThrow("native retirement unconfirmed");
  state.retireFails = false;
  await appHome.retire(work);
  state.openFails = false;
  await appHome.opener.open(sample);
  expect(dispatched.map(({ profile }) => profile)).toEqual([firstProfile, nextProfile]);
  expect(retired).toEqual([
    { profile: firstProfile, scope: work },
    { profile: firstProfile, scope: work },
    { scope: work },
    { profile: firstProfile, scope: work },
    { scope: work },
  ]);
});

test("a late launch acknowledgement cannot revive an already retired reservation", async () => {
  const dispatched = Promise.withResolvers<void>();
  const lateAck = Promise.withResolvers<void>();
  const retired = Promise.withResolvers<void>();
  const openedProfiles: string[] = [];
  const retiredProfiles: string[] = [];
  const profiles = [firstProfile, nextProfile];
  const home = androidAppHomeScreens({
    opener: createAppScreenOpener({
      platform: "android",
      invoke: async <T>(_command: string, args?: Record<string, unknown>) => {
        openedProfiles.push((args?.payload as AppScreenOpenRequest).profile);
        if (openedProfiles.length === 1) {
          dispatched.resolve();
          await lateAck.promise;
        }
        return undefined as T;
      },
      openExternalUrl: async () => { throw new Error("Unexpected external open"); },
    }),
    activeScope: () => work,
    newProfile: () => profiles.shift()!,
    async retireProfile({ profile }) {
      if (profile) retiredProfiles.push(profile);
      await retired.promise;
    },
  });
  const opening = home.opener.open(sample);
  await dispatched.promise;
  const firstRetirement = home.retire(work);
  const secondRetirement = home.retire(work);
  await expect(home.opener.open(sample)).rejects.toThrow("アプリを閉じて");
  retired.resolve();
  await Promise.all([firstRetirement, secondRetirement]);
  await home.opener.open(sample);
  lateAck.resolve();
  await expect(opening).rejects.toThrow("ログインが切り替わりました");
  expect(openedProfiles).toEqual([firstProfile, nextProfile]);
  expect(retiredProfiles).toEqual([firstProfile]);
});

test("Android app home proposes the official instance and preserves a pending platform callback", async () => {
  let payload: string | undefined;
  const bridge: NativeBridge = {
    capabilities: {} as NativeBridge["capabilities"],
    getLaunchPayload: async () => payload,
    openExternalUrl: async () => { throw new Error("Unexpected external sign-in"); },
  };
  const native = androidAppHomeBridge(bridge);
  expect(parseMobileConnectInput((await native.getLaunchPayload())!).hostUrl).toBe("https://app.takosumi.com");
  payload = "takosumi://oauth/callback";
  expect(await native.getLaunchPayload()).toBe(payload);
});

test("Android launches an authorized app in the scope's isolated WebView and refuses stale scopes", async () => {
  const opened: AppScreenOpenRequest[] = [];
  const profiles = [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    "33333333-3333-4333-8333-333333333333",
  ];
  let active: string | undefined = work;
  const native = createAppScreenOpener({
    platform: "android",
    invoke: async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "plugin:app-screen|open") opened.push(args?.payload as AppScreenOpenRequest);
      return undefined as T;
    },
    openExternalUrl: async () => { throw new Error("Unexpected external open"); },
  });
  const retired: { readonly profile?: string; readonly scope: string }[] = [];
  const home = androidAppHomeScreens({
    opener: native,
    activeScope: () => active,
    newProfile: () => profiles.shift()!,
    retireProfile: async (payload) => { retired.push(payload); },
  });
  await home.opener.open(sample);
  await home.opener.open(sample);
  expect(opened[0]!.profile).not.toBe("shared");
  expect(opened[0]!.key).toMatch(/^app-home:11111111-1111-4111-8111-111111111111:[0-9a-f]{64}$/);
  expect(opened[0]).toEqual(opened[1]);
  active = personal;
  await expect(home.opener.open(sample)).rejects.toThrow("ログイン");
  await home.opener.open({ ...sample, scope: personal });
  expect(opened[2]!.profile).not.toBe(opened[0]!.profile);
  expect(opened[2]!.key).not.toBe(opened[0]!.key);
  expect(await home.opener.pinShortcut(sample)).toBe(false);
  await home.retire(work);
  expect(retired).toEqual([{ profile: opened[0]!.profile, scope: work }, { scope: work }]);
  active = work;
  await home.opener.open(sample);
  expect(opened[3]!.profile).not.toBe(opened[0]!.profile);
  active = undefined;
  await expect(home.opener.open(sample)).rejects.toThrow("ログイン");
});

test("app home exchanges PKCE before discovering and opening an app without forwarding native credentials", async () => {
  const origin = "https://issuer.fixture.example";
  const credential = "native-only-fixture-access";
  const claims = Buffer.from(JSON.stringify({ iss: origin, aud: "registered-mobile", sub: "fixture-person" })).toString("base64url");
  const serverFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(origin);
    if (url.pathname === "/.well-known/openid-configuration") {
      return Response.json({ issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token" });
    }
    if (url.pathname === "/token") {
      const params = new URLSearchParams(String(init?.body));
      expect(params.get("client_id")).toBe("registered-mobile");
      expect(params.get("code")).toBe("fixture-code");
      const verifier = params.get("code_verifier");
      expect(verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/u);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier!)));
      expect(Buffer.from(digest).toString("base64url")).toBe(challenge);
      return Response.json({ access_token: credential, token_type: "Bearer", id_token: "fixture." + claims + ".fixture" });
    }
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + credential);
    if (url.pathname === "/api/v1/apps") return Response.json({ apps: [{
      capsuleId: "cap_fixture", name: "Fixture", role: "member", ownerDisplayName: "Fixture owner",
      state: "active", primaryAction: "open",
    }] });
    if (url.pathname === "/api/v1/capsules/cap_fixture/app") return Response.json({
      app: { kind: "takosumi.capsule-app@v1", capsuleId: "cap_fixture", screens: [{
        interfaceId: "screen", name: "Fixture screen", url: "https://app.example/",
      }] },
    });
    throw new Error("Unexpected fixture request: " + url.pathname);
  }) as typeof fetch;
  const bridge = androidAppHomeBridge({
    capabilities: {} as NativeBridge["capabilities"],
    storage: memoryStore(),
    secureStore: memorySecureStore(),
    getLaunchPayload: async () => undefined,
    openExternalUrl: async () => {},
  });
  const begin = await beginMobileOidcSignIn({
    adapter: productAdapter, discovery: { hostUrl: origin, oidcIssuer: origin, oidcClientId: "registered-mobile" },
    nativeBridge: bridge, fetch: serverFetch,
  });
  const authorization = new URL(begin.authorizationUrl);
  const challenge = authorization.searchParams.get("code_challenge") ?? "";
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  const callback = new URL("takosumi://oauth/callback");
  callback.search = new URLSearchParams({
    iss: origin, code: "fixture-code", state: authorization.searchParams.get("state")!,
  }).toString();
  const session = await completeMobileOidcSignIn({
    adapter: productAdapter, nativeBridge: bridge, callbackUrl: callback.href, fetch: serverFetch,
  });
  expect(session.accountId).toBe("fixture-person");
  const fetchBefore = globalThis.fetch;
  try {
    globalThis.fetch = serverFetch;
    const home = await loadLauncherHome(session);
    const apps = await loadAppScreens(session, home.apps.map(app => ({
      capsuleId: app.capsuleId, label: app.name, state: app.state,
    })));
    const launch = apps.screens.get("cap_fixture")!.screens[0]!;
    expect(launch.url).toBe("https://app.example/");
    const context = (await openContextFromSession(session))!;
    let request: AppScreenOpenRequest | undefined;
    const opener = createAppScreenOpener({
      platform: "android",
      invoke: async <T>(_command: string, args?: Record<string, unknown>) => {
        request = args?.payload as AppScreenOpenRequest;
        return undefined as T;
      },
      openExternalUrl: async () => { throw new Error("Unexpected browser request"); },
    });
    const appHome = androidAppHomeScreens({
      opener, activeScope: () => context.scope, retireProfile: async () => {},
    });
    await appHome.opener.open({
      ...sample, key: launch.interfaceId, url: launch.url, scope: context.scope,
    });
    expect(request?.url).toBe(launch.url);
    expect(request?.profile).not.toBe("shared");
    expect(JSON.stringify(request)).not.toContain(credential);
  } finally {
    globalThis.fetch = fetchBefore;
  }
});

test("retire falls back to scope-wide native retirement when JS reloaded without tracked profiles", async () => {
  const retired: Array<{ readonly profile?: string; readonly scope: string }> = [];
  const home = androidAppHomeScreens({
    opener: createAppScreenOpener({
      platform: "android",
      invoke: async () => undefined as never,
      openExternalUrl: async () => {},
    }),
    activeScope: () => work,
    retireProfile: async (payload) => { retired.push(payload); },
  });
  await home.retire(work);
  expect(retired).toEqual([{ scope: work }]);
  await home.retire("not-a-digest");
  expect(retired).toHaveLength(1);
});

test("resolvePendingAction restores original launcher entry key and rejects stale or cross-scope actions", async () => {
  const opened: AppScreenOpenRequest[] = [];
  let active: string | undefined = work;
  const home = androidAppHomeScreens({
    opener: createAppScreenOpener({
      platform: "android",
      invoke: async <T,>(_command: string, args?: Record<string, unknown>) => {
        opened.push(args?.payload as AppScreenOpenRequest);
        return undefined as T;
      },
      openExternalUrl: async () => {},
    }),
    activeScope: () => active,
    newProfile: () => firstProfile,
    retireProfile: async () => {},
  });
  await home.opener.open(sample);
  const nativeKey = opened[0]!.key;
  expect(nativeKey).toMatch(/^app-home:/);

  // Maps the hashed native key back to the original scoped launcher entry key.
  expect(home.resolvePendingAction({ kind: "choose", key: nativeKey, url: sample.url, reason: "change" }))
    .toEqual({ kind: "choose", key: sample.key, url: sample.url, reason: "change" });

  // Rejects actions belonging to another scope, unknown keys, or non-app-home keys.
  active = personal;
  expect(home.resolvePendingAction({ kind: "choose", key: nativeKey, url: sample.url, reason: "change" }))
    .toBeUndefined();
  active = work;
  expect(home.resolvePendingAction({ kind: "choose", key: sample.key, url: sample.url, reason: "change" }))
    .toBeUndefined();
  expect(home.resolvePendingAction({ kind: "choose", key: `app-home:${nextProfile}:${"0".repeat(64)}`, url: sample.url, reason: "change" }))
    .toBeUndefined();

  // Retiring the scope invalidates all previous native key bindings.
  await home.retire(work);
  expect(home.resolvePendingAction({ kind: "choose", key: nativeKey, url: sample.url, reason: "change" }))
    .toBeUndefined();
});

test("resolvePendingAction survives a JS document reload via sessionStorage and still drops after retirement", async () => {
  const store = new Map<string, string>();
  const sharedSessionStorage: Pick<Storage, "getItem" | "setItem"> = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value); },
  };
  const opened: AppScreenOpenRequest[] = [];
  const makeController = (active: () => string | undefined) =>
    androidAppHomeScreens({
      opener: createAppScreenOpener({
        platform: "android",
        invoke: async <T,>(_command: string, args?: Record<string, unknown>) => {
          opened.push(args?.payload as AppScreenOpenRequest);
          return undefined as T;
        },
        openExternalUrl: async () => {},
      }),
      activeScope: active,
      newProfile: () => firstProfile,
      retireProfile: async () => {},
      sessionStorage: sharedSessionStorage,
    });

  const beforeReload = makeController(() => work);
  await beforeReload.opener.open(sample);
  const nativeKey = opened[0]!.key;

  // Simulate JS reload after switching clients and returning to app-home.
  const retired: Array<{ readonly profile?: string; readonly scope: string }> = [];
  const makeReloadedController = (active: () => string | undefined, profileId: string) =>
    androidAppHomeScreens({
      opener: createAppScreenOpener({
        platform: "android",
        invoke: async <T,>(_command: string, args?: Record<string, unknown>) => {
          opened.push(args?.payload as AppScreenOpenRequest);
          return undefined as T;
        },
        openExternalUrl: async () => {},
      }),
      activeScope: active,
      newProfile: () => profileId,
      retireProfile: async (payload) => { retired.push(payload); },
      sessionStorage: sharedSessionStorage,
    });

  const afterReload = makeReloadedController(() => work, nextProfile);
  expect(afterReload.resolvePendingAction({ kind: "choose", key: nativeKey, url: sample.url, reason: "change" }))
    .toEqual({ kind: "choose", key: sample.key, url: sample.url, reason: "change" });

  // Opening a second app (profile B) after reload must NOT break chooser actions from surviving profile A.
  await afterReload.opener.open({ ...sample, key: "app:other:main" });
  expect(afterReload.resolvePendingAction({ kind: "choose", key: nativeKey, url: sample.url, reason: "change" }))
    .toEqual({ kind: "choose", key: sample.key, url: sample.url, reason: "change" });

  // Retiring the scope sweeps BOTH profile B and pre-reload surviving profile A, and drops all bindings.
  await afterReload.retire(work);
  expect(retired).toEqual([
    { profile: nextProfile, scope: work },
    { scope: work },
  ]);
  const afterSignOut = makeReloadedController(() => work, nextProfile);
  expect(afterSignOut.resolvePendingAction({ kind: "choose", key: nativeKey, url: sample.url, reason: "change" }))
    .toBeUndefined();
});

test("retire sweeps scope without sessionStorage, keeps scope blocked across failures, and deduplicates concurrent sweeps", async () => {
  const retired: Array<{ readonly profile?: string; readonly scope: string }> = [];
  const sweepGate = Promise.withResolvers<void>();
  let failExact = false;
  let failSweep = false;
  let holdSweep = false;
  const profiles = [firstProfile, nextProfile];
  const home = androidAppHomeScreens({
    opener: createAppScreenOpener({
      platform: "android",
      invoke: async () => undefined as never,
      openExternalUrl: async () => {},
    }),
    activeScope: () => work,
    newProfile: () => profiles.shift()!,
    sessionStorage: undefined,
    async retireProfile(payload) {
      retired.push(payload);
      if (payload.profile && failExact) throw new Error("exact failed");
      if (!payload.profile) {
        if (holdSweep) await sweepGate.promise;
        if (failSweep) throw new Error("sweep failed");
      }
    },
  });

  await home.opener.open(sample);
  // Failed exact retirement still attempts the scope-wide sweep, drops bindings, and keeps scope blocked.
  failExact = true;
  await expect(home.retire(work)).rejects.toThrow("exact failed");
  await expect(home.opener.open(sample)).rejects.toThrow("アプリを閉じて");
  expect(retired).toEqual([
    { profile: firstProfile, scope: work },
    { scope: work },
  ]);

  // Exact succeeds, scope sweep fails: scope stays blocked and retry does not re-run exact retirement.
  failExact = false;
  failSweep = true;
  await expect(home.retire(work)).rejects.toThrow("sweep failed");
  await expect(home.opener.open(sample)).rejects.toThrow("アプリを閉じて");
  expect(retired).toEqual([
    { profile: firstProfile, scope: work },
    { scope: work },
    { profile: firstProfile, scope: work },
    { scope: work },
  ]);

  // Concurrent retire calls deduplicate the scope sweep while keeping the scope blocked until resolved.
  failSweep = false;
  holdSweep = true;
  const r1 = home.retire(work);
  const r2 = home.retire(work);
  await expect(home.opener.open(sample)).rejects.toThrow("アプリを閉じて");
  sweepGate.resolve();
  await Promise.all([r1, r2]);
  expect(retired).toEqual([
    { profile: firstProfile, scope: work },
    { scope: work },
    { profile: firstProfile, scope: work },
    { scope: work },
    { scope: work },
  ]);

  // Once full scope retirement succeeds, a new profile can open.
  await home.opener.open(sample);
});
