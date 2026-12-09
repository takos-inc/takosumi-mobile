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
  const retired: { profile: string; scope: string }[] = [];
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
  expect(retired).toEqual([{ profile: opened[0]!.profile, scope: work }]);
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
