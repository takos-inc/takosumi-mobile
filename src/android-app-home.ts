import { createMobileConnectUrl, type NativeBridge } from "@takosjp/mobile-kit";
import type { AppScreenOpener } from "./app-screen-native.ts";
import { productAdapter } from "./product.ts";
import { newWebProfile, OFFICIAL_TAKOSUMI_ORIGIN } from "./web-connections.ts";

export function androidAppHomeBridge(bridge: NativeBridge): NativeBridge {
  return {
    ...bridge,
    async getLaunchPayload() {
      const payload = await bridge.getLaunchPayload();
      return payload ?? createMobileConnectUrl({
        scheme: productAdapter.mobileScheme,
        product: productAdapter.product,
        hostUrl: OFFICIAL_TAKOSUMI_ORIGIN,
      });
    },
  };
}

/**
 * A process-local app profile is allocated from an authenticated launcher scope.
 * The old shared app profile and the user's Web connection profiles are separate.
 */
export function androidAppHomeScreens(input: {
  readonly opener: AppScreenOpener;
  readonly activeScope: () => string | undefined;
  readonly retireProfile: (payload: { profile: string; scope: string }) => Promise<void>;
  readonly newProfile?: () => string;
}) {
  const profiles = new Map<string, string>();
  const retiring = new Set<string>();
  const opener: AppScreenOpener = {
    ...input.opener,
    async capabilities() {
      return { ...await input.opener.capabilities(), pinShortcut: false };
    },
    async pinShortcut() {
      return false;
    },
    async open(request) {
      const scope = input.activeScope();
      if (!scope || request.scope !== scope || retiring.has(scope) || !/^[0-9a-f]{64}$/u.test(scope)) {
        throw new Error("アプリを開くには、このTakosumiにログインしてください。");
      }
      const profile = profiles.get(scope) ?? (input.newProfile ?? newWebProfile)();
      profiles.set(scope, profile);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request.key)));
      const target = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (input.activeScope() !== scope || profiles.get(scope) !== profile || retiring.has(scope)) {
        throw new Error("ログインが切り替わりました。ホームからもう一度開いてください。");
      }
      await input.opener.open({ ...request, profile, key: `app-home:${profile}:${target}` });
    },
  };
  return {
    opener,
    async retire(scope: string) {
      const profile = profiles.get(scope);
      if (!profile) return;
      retiring.add(scope);
      await input.retireProfile({ profile, scope });
      profiles.delete(scope);
      retiring.delete(scope);
    },
  };
}
