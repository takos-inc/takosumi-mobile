import {
  parseTakosumiInstallHandoffUrl,
  type TakosumiInstallHandoff,
} from "@takosjp/mobile-kit";
import { hasValidInstallHandoffBytes } from "./install-handoff.ts";

/** Shell preferences only. Web sessions remain in the engine's cookie store. */
export interface WebConnection {
  readonly origin: string;
  readonly name: string;
  readonly profile: string;
}

export const CONNECTIONS_KEY = "takosumi.web-connections.v2";
export const LEGACY_CONNECTIONS_KEY = "takosumi.web-connections.v1";
export const WEB_CLIENT_KEY = "takosumi.web-client.selected.v1";
export const OFFICIAL_TAKOSUMI_ORIGIN = "https://app.takosumi.com";
export const ANDROID_APP_HOME_HREF = "?web-client=app";

export type TakosumiEntry = "web" | "legacy" | "app-home";

/** The mobile launcher is opt-in and specific to the supported device class. */
export function selectTakosumiEntry(
  search: string,
  storage?: Pick<Storage, "getItem" | "setItem">,
  androidAppHome = false,
): TakosumiEntry {
  const requested = new URLSearchParams(search).get("web-client");
  const explicit = requested === "1" || requested === "0" ||
    (requested === "app" && androidAppHome);
  let selected = explicit ? requested : null;
  try {
    if (explicit && selected) storage?.setItem(WEB_CLIENT_KEY, selected);
    if (!explicit) selected = storage?.getItem(WEB_CLIENT_KEY) ?? null;
  } catch { /* The explicit choice still works without preferences. */ }
  if (selected === "app" && androidAppHome) return "app-home";
  return selected === "0" ? "legacy" : "web";
}

export function connectionOrigin(input: string): string {
  const text = input.trim();
  if (!text || text.length > 2048 || /[\s\\]/u.test(text)) {
    throw new Error("Takosumiの接続先URLを入力してください。");
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("https:// から始まる接続先を入力してください。");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    url.protocol !== "https:" || !host ||
    host === "localhost" || host.endsWith(".localhost") ||
    url.username || url.password || url.pathname !== "/" ||
    url.search || url.hash || text.includes("?") || text.includes("#")
  ) {
    throw new Error("接続先には https://example.com のようにサイトのURLだけを指定してください。");
  }
  return url.origin;
}

export function isWebProfile(value: string): boolean {
  return value === "shared" || /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

/** Use the same Web Crypto primitive as the mobile kit; no randomUUID capability is required. */
export function newWebProfile(random: Pick<Crypto, "getRandomValues"> = crypto): string {
  const bytes = new Uint8Array(16);
  random.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function webConnection(input: string, name = "", profile: string = newWebProfile()): WebConnection {
  const origin = connectionOrigin(input);
  const title = name.trim();
  if (title.length > 80 || /[\p{Cc}\p{Cf}]/u.test(title)) {
    throw new Error("接続先の名前は80文字以内で入力してください。");
  }
  if (!isWebProfile(profile)) throw new Error("接続先のログイン領域が正しくありません。");
  return { origin, name: title || new URL(origin).host.slice(0, 80), profile };
}

export function newWebConnection(current: readonly WebConnection[], input: string, name = ""): WebConnection {
  const connection = webConnection(input, name);
  const names = new Set(current.filter((item) => item.origin === connection.origin).map((item) => item.name));
  let title = connection.name;
  for (let number = 2; names.has(title); number++) {
    const suffix = `（${number}）`;
    title = connection.name.slice(0, 80 - suffix.length) + suffix;
  }
  return { ...connection, name: title };
}

export function connectionKey(connection: WebConnection): string {
  // Preserve the v1 shared screen identity and its restorable page.
  return connection.profile === "shared" ? `web-home:${connection.origin}` :
    `web-home:${connection.profile}:${connection.origin}`;
}

const CONNECTIONS_UNREADABLE = "接続先の保存内容を読み込めませんでした。";

export function inspectWebConnections(storage?: Pick<Storage, "getItem">): {
  readonly connections: readonly WebConnection[];
  readonly writable: boolean;
  readonly source?: { readonly key: string; readonly raw: string | null };
} {
  if (!storage) return { connections: [], writable: false };
  try {
    const current = storage.getItem(CONNECTIONS_KEY);
    const legacy = current === null;
    const raw = legacy ? storage.getItem(LEGACY_CONNECTIONS_KEY) : current;
    const key = legacy ? LEGACY_CONNECTIONS_KEY : CONNECTIONS_KEY;
    return { ...inspectConnectionRows(raw, legacy), source: { key, raw } };
  } catch {
    return { connections: [], writable: false };
  }
}

export function loadWebConnections(storage?: Pick<Storage, "getItem">): readonly WebConnection[] {
  if (!storage) return [];
  const result = inspectWebConnections(storage);
  if (!result.writable) throw new Error(CONNECTIONS_UNREADABLE);
  return result.connections;
}

export function decodeConnections(raw: string | null, legacy = false): readonly WebConnection[] {
  const result = inspectConnectionRows(raw, legacy);
  if (!result.writable) throw new Error(CONNECTIONS_UNREADABLE);
  return result.connections;
}

/** A bad row must not obscure usable profiles or make their source replaceable. */
function inspectConnectionRows(raw: string | null, legacy: boolean) {
  let data: unknown;
  try {
    data = raw === null ? [] : JSON.parse(raw);
  } catch {
    return { connections: [], writable: false };
  }
  if (!Array.isArray(data)) return { connections: [], writable: false };
  const connections: WebConnection[] = [];
  let writable = data.length <= 32;
  for (const item of data.slice(0, 32)) {
    try {
      if (!item || typeof item !== "object" ||
          typeof item.origin !== "string" || typeof item.name !== "string") throw new Error();
      const profile = legacy && item.profile === undefined ? "shared" : item.profile;
      if (typeof profile !== "string") throw new Error();
      const connection = webConnection(item.origin, item.name, profile);
      if (!connections.some((value) => connectionKey(value) === connectionKey(connection))) connections.push(connection);
    } catch {
      writable = false;
    }
  }
  return { connections, writable };
}

export function webHomeRequest(connection: WebConnection) {
  const checked = webConnection(connection.origin, connection.name, connection.profile);
  const { origin, profile } = checked;
  return {
    key: connectionKey(checked),
    url: `${origin}/`,
    title: checked.name,
    profile,
    scope: connectionKey(checked),
    resume: true,
    webHome: true,
  } as const;
}

/**
 * Validates and normalizes `handoff.targetHostUrl` as a WebHome origin.
 * Returns `undefined` when the handoff omitted a target host (`takosumi://install`),
 * or throws when `targetHostUrl` is not a valid public https WebHome origin.
 */
export function webHomeInstallHostOrigin(handoff: TakosumiInstallHandoff): string | undefined {
  if (!handoff.targetHostUrl) return undefined;
  return connectionOrigin(handoff.targetHostUrl);
}

/**
 * Builds an explicit, non-resuming WebHome open request for a validated
 * `/install?...` handoff on `connection`'s isolated profile.
 *
 * Refuses cross-origin mismatches when `handoff.targetHostUrl` names a host,
 * and re-validates the final `${origin}${installPath}` URL against the strict
 * 9-parameter whitelist so arbitrary non-`/install` paths can never be opened.
 */
export function webHomeInstallRequest(
  connection: WebConnection,
  handoff: TakosumiInstallHandoff,
) {
  const checked = webConnection(connection.origin, connection.name, connection.profile);
  const requestedOrigin = webHomeInstallHostOrigin(handoff);
  if (requestedOrigin && requestedOrigin !== checked.origin) {
    throw new Error(`このインストール要求は ${requestedOrigin} 向けです。`);
  }
  const candidateUrl = `${checked.origin}${handoff.installPath}`;
  if (!handoff.installPath.startsWith("/install?")) {
    throw new Error("インストール要求のURLを確認できませんでした。");
  }
  const verified = parseTakosumiInstallHandoffUrl(candidateUrl);
  if (
    !verified ||
    verified.targetHostUrl !== checked.origin ||
    verified.installPath !== handoff.installPath ||
    !hasValidInstallHandoffBytes(verified, candidateUrl)
  ) {
    throw new Error("インストール要求のURLを確認できませんでした。");
  }
  return {
    key: connectionKey(checked),
    url: `${checked.origin}${verified.installPath}`,
    title: checked.name,
    profile: checked.profile,
    scope: connectionKey(checked),
    resume: false,
    webHome: true,
  } as const;
}
