import { createMobileConnectUrl, type NativeBridge } from "@takosjp/mobile-kit";
import type { AppScreenAction, AppScreenOpener } from "./app-screen-native.ts";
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
  readonly retireProfile: (payload: { readonly profile?: string; readonly scope: string }) => Promise<void>;
  readonly newProfile?: () => string;
}) {
  type Profile = {
    readonly id: string;
    opening: boolean;
    dispatched: boolean;
    opened: boolean;
    blocked: boolean;
    retirement?: Promise<void>;
  };
  type NativeKeyBinding = {
    readonly entryKey: string;
    readonly profileId: string;
    readonly scope: string;
  };
  const profiles = new Map<string, Profile>();
  const nativeKeys = new Map<string, NativeKeyBinding>();
  function dropNativeKeys(scope: string, profileId?: string) {
    for (const [key, binding] of nativeKeys) {
      if (binding.scope === scope && (!profileId || binding.profileId === profileId)) {
        nativeKeys.delete(key);
      }
    }
  }
  function retire(scope: string, profile: Profile): Promise<void> {
    if (profile.retirement) return profile.retirement;
    profile.blocked = true;
    dropNativeKeys(scope, profile.id);
    profile.retirement = Promise.resolve().then(async () => {
      if (profile.dispatched) await input.retireProfile({ profile: profile.id, scope });
      if (profiles.get(scope) === profile) profiles.delete(scope);
    }).finally(() => {
      profile.retirement = undefined;
    });
    return profile.retirement;
  }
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
      if (!scope || request.scope !== scope || !/^[0-9a-f]{64}$/u.test(scope)) {
        throw new Error("アプリを開くには、このTakosumiにログインしてください。");
      }
      const profile = profiles.get(scope) ?? {
        id: (input.newProfile ?? newWebProfile)(),
        opening: false,
        dispatched: false,
        opened: false,
        blocked: false,
      };
      if (profile.blocked) throw new Error("このログインで開いたアプリを閉じてから、もう一度開いてください。");
      if (profile.opening) throw new Error("アプリを開いています。");
      profile.opening = true;
      profiles.set(scope, profile);
      const isCurrent = () => input.activeScope() === scope && profiles.get(scope) === profile && !profile.blocked;
      const assertCurrent = () => {
        if (!isCurrent()) throw new Error("ログインが切り替わりました。ホームからもう一度開いてください。");
      };
      try {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request.key)));
        const target = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
        assertCurrent();
        const nativeKey = `app-home:${profile.id}:${target}`;
        profile.dispatched = true;
        nativeKeys.set(nativeKey, { entryKey: request.key, profileId: profile.id, scope });
        await input.opener.open({ ...request, profile: profile.id, key: nativeKey });
        assertCurrent();
        profile.opened = true;
      } catch (error) {
        // An invoke rejection alone cannot tell us whether a task was launched.
        if (!profile.opened && profiles.get(scope) === profile && !profile.blocked) {
          try {
            await retire(scope, profile);
          } catch {
            // Keep the scope blocked until its exact retirement is acknowledged.
          }
        }
        throw error;
      } finally {
        profile.opening = false;
      }
    },
  };
  return {
    opener,
    resolvePendingAction(action: AppScreenAction): AppScreenAction | undefined {
      if (!action.key.startsWith("app-home:")) return undefined;
      const binding = nativeKeys.get(action.key);
      const scope = input.activeScope();
      if (!binding || !scope || binding.scope !== scope) return undefined;
      const profile = profiles.get(scope);
      if (!profile || profile.id !== binding.profileId || profile.blocked) return undefined;
      return { ...action, key: binding.entryKey };
    },
    async retire(scope: string) {
      const profile = profiles.get(scope);
      if (profile) {
        await retire(scope, profile);
      } else if (/^[0-9a-f]{64}$/u.test(scope)) {
        dropNativeKeys(scope);
        await input.retireProfile({ scope });
      }
    },
  };
}
