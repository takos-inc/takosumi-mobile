import { expect, test } from "bun:test";
import type { NativeBridge } from "@takosjp/mobile-kit";
import {
  installHandoffProductLabel,
  installHandoffSourceLabel,
  parseInstallHandoffDeepLink,
  resolveInstallHandoffTargetUrl,
  withInstallHandoffDeepLinks,
  type ParsedInstallHandoffDeepLink,
} from "../src/install-handoff.ts";

function fakeBridge(input?: {
  readonly launchPayload?: string;
}): {
  readonly bridge: NativeBridge;
  readonly emit: (payload: string) => void;
} {
  let listener: ((payload: string) => void) | undefined;
  return {
    bridge: {
      capabilities: {
        launchPayload: true,
        launchPayloadEvents: true,
        externalBrowser: true,
        inAppBrowser: false,
        qrScanner: false,
        localNotifications: false,
        pushNotifications: false,
        biometricAuth: false,
        callIntent: false,
        clipboardText: false,
        secureStorage: false,
        persistentStorage: false,
      },
      async getLaunchPayload() {
        return input?.launchPayload;
      },
      async onLaunchPayload(handler) {
        listener = handler;
        return () => {
          listener = undefined;
        };
      },
      async openExternalUrl() {},
    },
    emit(payload) {
      listener?.(payload);
    },
  };
}

test("Universal/App Link /install is strictly validated and forwards a clean host connect payload", async () => {
  const nonce = "nonce_0123456789ABCDEF";
  const universalLink =
    `https://app.takosumi.com/install?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git&path=deploy%2Ftakoform-edge-v1&product=yurucommu&return_uri=yurucommu%3A%2F%2Fconnect&handoff_nonce=${nonce}`;
  const seen: ParsedInstallHandoffDeepLink[] = [];
  const { bridge } = fakeBridge({ launchPayload: universalLink });
  const wrapped = withInstallHandoffDeepLinks(bridge, (result) => {
    seen.push(result);
  });

  const forwarded = await wrapped.getLaunchPayload();
  expect(forwarded).toBe(
    "takosumi://connect?host_url=https%3A%2F%2Fapp.takosumi.com&product=takosumi",
  );
  // Repeated reads of the initial launch payload do not re-trigger the handoff.
  expect(await wrapped.getLaunchPayload()).toBeUndefined();
  expect(seen).toHaveLength(1);
  const first = seen[0]!;
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error("expected valid handoff");

  expect(first.handoff.targetHostUrl).toBe("https://app.takosumi.com");
  expect(first.handoff.git).toBe("https://github.com/takos-inc/yurucommu.git");
  expect(first.handoff.path).toBe("deploy/takoform-edge-v1");
  expect(first.handoff.product).toBe("yurucommu");
  expect(first.handoff.returnUri).toBe("yurucommu://connect");
  expect(first.handoff.handoffNonce).toBe(nonce);
  expect(installHandoffSourceLabel(first.handoff)).toBe(
    "github.com/takos-inc/yurucommu",
  );
  expect(installHandoffProductLabel(first.handoff)).toBe("Yurucommu");

  const resolved = resolveInstallHandoffTargetUrl(first.handoff, {
    hostUrl: "https://app.takosumi.com",
  });
  expect(resolved).toEqual({
    ok: true,
    targetHostUrl: "https://app.takosumi.com",
    url: `https://app.takosumi.com/install?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Fyurucommu.git&path=deploy%2Ftakoform-edge-v1&product=yurucommu&return_uri=yurucommu%3A%2F%2Fconnect&handoff_nonce=${nonce}`,
  });

  const mismatch = resolveInstallHandoffTargetUrl(first.handoff, {
    hostUrl: "https://other-takosumi.example",
  });
  expect(mismatch).toEqual({
    ok: false,
    reason: "host-mismatch",
    targetHostUrl: "https://app.takosumi.com",
    activeHostUrl: "https://other-takosumi.example",
  });
});

test("takosumi://install is host-agnostic and resolves against the active signed-in host", async () => {
  const nonce = "nonce_0123456789ABCDEF";
  const link =
    `takosumi://install?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Ftakos.git&path=deploy%2Ftakoform-edge-v1&product=takos&return_uri=takos%3A%2F%2Fconnect&handoff_nonce=${nonce}`;
  const seen: ParsedInstallHandoffDeepLink[] = [];
  const forwardedPayloads: string[] = [];
  const { bridge, emit } = fakeBridge();
  const wrapped = withInstallHandoffDeepLinks(bridge, (result) => {
    seen.push(result);
  });

  await wrapped.onLaunchPayload?.((payload) => forwardedPayloads.push(payload));
  emit(link);

  expect(forwardedPayloads).toEqual([]);
  expect(seen).toHaveLength(1);
  const first = seen[0]!;
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error("expected valid handoff");

  expect(first.handoff.targetHostUrl).toBeUndefined();
  const resolved = resolveInstallHandoffTargetUrl(first.handoff, {
    hostUrl: "https://selfhost.takosumi.example",
  });
  expect(resolved).toEqual({
    ok: true,
    targetHostUrl: "https://selfhost.takosumi.example",
    url: `https://selfhost.takosumi.example/install?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Ftakos.git&path=deploy%2Ftakoform-edge-v1&product=takos&return_uri=takos%3A%2F%2Fconnect&handoff_nonce=${nonce}`,
  });
});

test("malformed /install links fail closed and never leak to MobileClientShell", async () => {
  const seen: ParsedInstallHandoffDeepLink[] = [];
  const forwardedPayloads: string[] = [];
  const { bridge, emit } = fakeBridge();
  const wrapped = withInstallHandoffDeepLinks(bridge, (result) => {
    seen.push(result);
  });
  await wrapped.onLaunchPayload?.((payload) => forwardedPayloads.push(payload));

  for (const invalid of [
    "http://app.takosumi.com/install?git=https://github.com/acme/app.git",
    "https://app.takosumi.com/install/extra?git=https://github.com/acme/app.git",
    "https://app.takosumi.com/install-foo?git=https://github.com/acme/app.git",
    "https://app.takosumi.com/install?git=https://github.com/acme/app.git&extra=1",
    "https://app.takosumi.com/install?git=https://github.com/acme/app.git&handoff_nonce=nonce_0123456789ABCDEF",
    "https://app.takosumi.com/install?git=https://github.com/acme/app.git&product=yurucommu&return_uri=javascript://x/%0Aalert(1)//",
    "takosumi://install?git=https://github.com/acme/app.git&path=../escape",
    "takosumi://install/extra?git=https://github.com/acme/app.git",
  ]) {
    emit(invalid);
  }

  expect(forwardedPayloads).toEqual([]);
  expect(seen).toHaveLength(8);
  expect(seen.every((entry) => !entry.ok)).toBe(true);

  const launchSeen: ParsedInstallHandoffDeepLink[] = [];
  const invalidLaunch = withInstallHandoffDeepLinks(
    fakeBridge({
      launchPayload:
        "https://app.takosumi.com/install/extra?git=https://github.com/acme/app.git",
    }).bridge,
    (result) => launchSeen.push(result),
  );
  expect(await invalidLaunch.getLaunchPayload()).toBeUndefined();
  expect(launchSeen).toHaveLength(1);
  expect(launchSeen[0]?.ok).toBe(false);
});

test("non-install deep links pass through untouched", async () => {
  const seen: ParsedInstallHandoffDeepLink[] = [];
  const forwardedPayloads: string[] = [];
  const { bridge, emit } = fakeBridge();
  const wrapped = withInstallHandoffDeepLinks(bridge, (result) => {
    seen.push(result);
  });
  await wrapped.onLaunchPayload?.((payload) => forwardedPayloads.push(payload));

  const passthrough = [
    "takosumi://oauth/callback?code=abc&state=xyz&iss=https%3A%2F%2Fapp.takosumi.com",
    "takosumi://connect?host_url=https%3A%2F%2Fapp.takosumi.com&product=takosumi",
    "takosumi://open?path=%2Fservices%2Fcap_1",
    "takosumi://app?url=https%3A%2F%2Fcommu.example%2F",
    "https://app.takosumi.com/services/cap_1",
  ];
  for (const payload of passthrough) {
    expect(parseInstallHandoffDeepLink(payload)).toBeUndefined();
    emit(payload);
  }

  expect(seen).toEqual([]);
  expect(forwardedPayloads).toEqual(passthrough);
});
