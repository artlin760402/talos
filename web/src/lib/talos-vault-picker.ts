/** Talos sidebar vault picker — dashboard half of the key button.
 *
 * Lists saved vault logins for the sidebar page's origin (metadata
 * only: label/identifier/origin, via the gateway `vault.list` RPC)
 * and, on a pick, asks the Rust shell (`vault_fill_sidebar`) to fill
 * it into the native sidebar webview.
 *
 * Security contract: the password NEVER enters dashboard JS. The
 * dashboard hands Rust only the opaque vault handle, the exact
 * origin, and a one-shot gateway WS auth URL; Rust opens its own
 * gateway socket, the backend resolves the secret, and the
 * secret-bearing fill script travels Rust → sidebar page only
 * (see talos-shell/src-tauri/src/vault_fill.rs). The fill result
 * carries counts/origin only. Nothing here logs or persists secrets;
 * the master password for an unlock is consumed by the unlock RPC
 * and wiped by the component.
 */

import { tauriInvoke } from "@/lib/talos-sidebar";

// Gateway/api imports are dynamic (inside the functions below) so the
// pure origin/list logic stays unit-testable without the dashboard
// runtime chain.

export interface VaultLogin {
  allowed_origins?: string[] | null;
  backend: string;
  id: string;
  identifier?: string | null;
  kind: string;
  label: string;
  origin?: string | null;
}

export interface VaultSource {
  display_name: string;
  enabled: boolean;
  installed: boolean;
  name: string;
  needs_unlock: boolean;
  unlocked: boolean;
}

export interface VaultFillResult {
  error?: string | null;
  error_type?: string | null;
  filled_fields?: number | null;
  origin?: string | null;
  success: boolean;
}

/** `https://Example.com:443/login` → `https://example.com`; null for
 *  pages a login can't belong to. */
export function pageOrigin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

/** Logins saved for exactly this origin — no parent-domain or
 *  wildcard match, the same rule the backend fill enforces. */
export function loginsForOrigin(
  items: readonly VaultLogin[],
  origin: string,
): VaultLogin[] {
  return items.filter(
    (item) =>
      item.kind === "login" &&
      (item.origin === origin || (item.allowed_origins ?? []).includes(origin)),
  );
}

/** Password managers that could contribute logins once unlocked. */
export function lockedSources(
  sources: readonly VaultSource[],
): VaultSource[] {
  return sources.filter(
    (source) =>
      source.needs_unlock && source.enabled && source.installed && !source.unlocked,
  );
}

async function profileParams(): Promise<Record<string, unknown>> {
  const { getManagementProfile } = await import("@/lib/api");
  const profile = getManagementProfile();
  return profile ? { profile } : {};
}

async function gatewayRpc<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const { GatewayClient } = await import("@/lib/gatewayClient");
  const gw = new GatewayClient();
  try {
    await gw.connect();
    return await gw.request<T>(method, { ...(await profileParams()), ...params });
  } finally {
    gw.close();
  }
}

export async function listVaultLogins(
  origin: string,
): Promise<{ logins: VaultLogin[]; locked: VaultSource[] }> {
  const [list, sources] = await Promise.all([
    gatewayRpc<{ items?: VaultLogin[] }>("vault.list"),
    gatewayRpc<{ sources?: VaultSource[] }>("vault.sources"),
  ]);
  return {
    logins: loginsForOrigin(list.items ?? [], origin),
    locked: lockedSources(sources.sources ?? []),
  };
}

/** Unlock a password manager. The master password is passed straight
 *  to the gateway RPC and never stored by the dashboard. */
export async function unlockVaultSource(
  name: string,
  masterPassword: string,
): Promise<void> {
  await gatewayRpc("vault.unlock", { name, password: masterPassword });
}

/** Fill `login` into the sidebar page via the Rust shell. Only the
 *  handle, exact origin, profile, and a one-shot WS auth URL cross
 *  into Rust; the secret never crosses back. */
export async function fillSidebarLogin(
  login: VaultLogin,
  origin: string,
): Promise<VaultFillResult> {
  const invoke = tauriInvoke();
  if (!invoke) {
    return { success: false, error: "Vault fill needs the Talos shell." };
  }
  const [{ buildHermesWebSocketUrl }, { HERMES_BASE_PATH, buildWsAuthParam, getManagementProfile }] =
    await Promise.all([import("@hermes/shared"), import("@/lib/api")]);
  const authParam = await buildWsAuthParam();
  const wsUrl = buildHermesWebSocketUrl({
    authParam,
    basePath: HERMES_BASE_PATH,
    path: "/api/ws",
  });
  const result = (await invoke("vault_fill_sidebar", {
    handle: login.id,
    origin,
    wsUrl,
    profile: getManagementProfile() || null,
  })) as VaultFillResult;
  return result;
}
