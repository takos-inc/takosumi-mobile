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

const ANDROID_APP_HOME_KEYS_STORAGE = "takosumi.android-app-home.keys.v1";
const MAX_PERSISTED_NATIVE_KEYS = 128;

type NativeKeyBinding = {
  readonly entryKey: string;
  readonly profileId: string;
  readonly scope: string;
};

function defaultSessionStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

function readPersistedNativeKeys(
  storage: Pick<Storage, "getItem"> | undefined,
): Map<string, NativeKeyBinding> {
  const result = new Map<string, NativeKeyBinding>();
  try {
    const raw = storage?.getItem(ANDROID_APP_HOME_KEYS_STORAGE);
    if (!raw) return result;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return result;
    for (const item of parsed) {
      if (
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === "string" &&
        item[1] &&
        typeof item[1] === "object"
      ) {
        const { entryKey, profileId, scope } = item[1] as Record<string, unknown>;
        if (
          typeof entryKey === "string" &&
          typeof profileId === "string" &&
          typeof scope === "string"
        ) {
          result.set(item[0], { entryKey, profileId, scope });
        }
      }
    }
  } catch {
    /* Ignore unavailable or malformed process-local session storage. */
  }
  return result;
}

function writePersistedNativeKeys(
  storage: Pick<Storage, "setItem"> | undefined,
  entries: Map<string, NativeKeyBinding>,
): void {
  try {
    const trimmed = [...entries.entries()].slice(-MAX_PERSISTED_NATIVE_KEYS);
    storage?.setItem(ANDROID_APP_HOME_KEYS_STORAGE, JSON.stringify(trimmed));
  } catch {
    /* Best-effort persistence across same-process document reloads. */
  }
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
  readonly sessionStorage?: Pick<Storage, "getItem" | "setItem">;
}) {
  type Profile = {
    readonly id: string;
    opening: boolean;
    dispatched: boolean;
    opened: boolean;
    blocked: boolean;
    retired: boolean;
    retirement?: Promise<void>;
  };
  const storage = "sessionStorage" in input ? input.sessionStorage : defaultSessionStorage();
  const profiles = new Map<string, Profile>();
  const blockedScopes = new Set<string>();
  const scopeRetirements = new Map<string, Promise<void>>();
  const nativeKeys = readPersistedNativeKeys(storage);
  function rememberNativeKey(nativeKey: string, binding: NativeKeyBinding) {
    nativeKeys.delete(nativeKey);
    nativeKeys.set(nativeKey, binding);
    while (nativeKeys.size > MAX_PERSISTED_NATIVE_KEYS) {
      const oldest = nativeKeys.keys().next().value;
      if (oldest === undefined) break;
      nativeKeys.delete(oldest);
    }
    writePersistedNativeKeys(storage, nativeKeys);
  }
  function dropNativeKeys(scope: string, profileId?: string) {
    let changed = false;
    for (const [key, binding] of nativeKeys) {
      if (binding.scope === scope && (!profileId || binding.profileId === profileId)) {
        nativeKeys.delete(key);
        changed = true;
      }
    }
    if (changed) writePersistedNativeKeys(storage, nativeKeys);
  }
  function retirePendingLaunch(scope: string, profile: Profile): Promise<void> {
    if (profile.retirement) return profile.retirement;
    profile.blocked = true;
    dropNativeKeys(scope, profile.id);
    profile.retirement = Promise.resolve().then(async () => {
      if (profile.dispatched && !profile.retired) {
        await input.retireProfile({ profile: profile.id, scope });
        profile.retired = true;
      }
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
      if (blockedScopes.has(scope)) {
        throw new Error("このログインで開いたアプリを閉じてから、もう一度開いてください。");
      }
      const profile = profiles.get(scope) ?? {
        id: (input.newProfile ?? newWebProfile)(),
        opening: false,
        dispatched: false,
        opened: false,
        blocked: false,
        retired: false,
      };
      if (profile.blocked) throw new Error("このログインで開いたアプリを閉じてから、もう一度開いてください。");
      if (profile.opening) throw new Error("アプリを開いています。");
      profile.opening = true;
      profiles.set(scope, profile);
      const isCurrent = () =>
        input.activeScope() === scope &&
        !blockedScopes.has(scope) &&
        profiles.get(scope) === profile &&
        !profile.blocked;
      const assertCurrent = () => {
        if (!isCurrent()) throw new Error("ログインが切り替わりました。ホームからもう一度開いてください。");
      };
      try {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request.key)));
        const target = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
        assertCurrent();
        const nativeKey = `app-home:${profile.id}:${target}`;
        profile.dispatched = true;
        rememberNativeKey(nativeKey, { entryKey: request.key, profileId: profile.id, scope });
        await input.opener.open({ ...request, profile: profile.id, key: nativeKey });
        assertCurrent();
        profile.opened = true;
      } catch (error) {
        // An invoke rejection alone cannot tell us whether a task was launched.
        if (!profile.opened && profiles.get(scope) === profile && !profile.blocked && !blockedScopes.has(scope)) {
          try {
            await retirePendingLaunch(scope, profile);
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
      if (!binding || !scope || binding.scope !== scope || blockedScopes.has(scope)) return undefined;
      const profile = profiles.get(scope);
      // Only reject if this exact profile is currently blocked/retiring; a
      // surviving pre-reload activity for the same active scope stays resolvable
      // even after a newer profile is opened in this document.
      if (profile && profile.id === binding.profileId && profile.blocked) return undefined;
      return { ...action, key: binding.entryKey };
    },
    async retire(scope: string) {
      if (!/^[0-9a-f]{64}$/u.test(scope)) return;
      const existing = scopeRetirements.get(scope);
      if (existing) return existing;
      blockedScopes.add(scope);
      dropNativeKeys(scope);
      const tracked = profiles.get(scope);
      if (tracked) tracked.blocked = true;
      const pending = Promise.resolve().then(async () => {
        let firstError: unknown;
        if (tracked) {
          if (tracked.retirement) {
            try {
              await tracked.retirement;
            } catch {
              // Retry exact retirement below before performing the scope-wide sweep.
            }
          }
          if (tracked.dispatched && !tracked.retired) {
            try {
              await input.retireProfile({ profile: tracked.id, scope });
              tracked.retired = true;
            } catch (error) {
              firstError = error;
            }
          }
        }
        // Always attempt native scope-wide retirement even if exact-profile
        // teardown failed, so pre-reload surviving profiles are still swept
        // while keeping the scope blocked until both retirements succeed.
        try {
          await input.retireProfile({ scope });
        } catch (error) {
          firstError ??= error;
        }
        if (firstError !== undefined) throw firstError;
        if (tracked && profiles.get(scope) === tracked) profiles.delete(scope);
        blockedScopes.delete(scope);
      }).finally(() => {
        if (scopeRetirements.get(scope) === pending) scopeRetirements.delete(scope);
      });
      scopeRetirements.set(scope, pending);
      return pending;
    },
  };
}
