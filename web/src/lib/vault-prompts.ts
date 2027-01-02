/**
 * Vault server→client prompts (`vault.save_login`, `vault.unlock_prompt`,
 * `vault.code`) for the Talos dashboard.
 *
 * The gateway asks the renderer a question and blocks the agent thread on
 * the response frame (`gateway/session_vault_prompt.py`,
 * `tui_gateway/agent_callbacks.py`). The answer is always `{ value }`:
 * save-login carries `JSON.stringify({ identifier, password })`, unlock
 * and one-time-code carry the raw string, and a cancel is the empty
 * string — exactly the Desktop protocol
 * (`apps/desktop/src/components/prompt-overlays.tsx`).
 *
 * Secrets travel only in the response frame: nothing here logs, persists,
 * or copies them anywhere else.
 */

import type { ServerRequest, ServerRequestHandler } from "@hermes/shared";

export type VaultPromptMethod =
  | "vault.save_login"
  | "vault.unlock_prompt"
  | "vault.code";

export interface VaultPrompt {
  id: string;
  method: VaultPromptMethod;
  /** save_login: the origin the login will be saved for. */
  origin: string;
  /** save_login / code: human-readable site, falls back to origin. */
  site: string;
  /** unlock_prompt: password-manager backend id. */
  backend: string;
  /** unlock_prompt: human-readable backend name. */
  displayName: string;
  /** code: delivery hint (e.g. masked email), may be empty. */
  hint: string;
  respond: ServerRequest["respond"];
}

const VAULT_METHODS: ReadonlySet<string> = new Set([
  "vault.save_login",
  "vault.unlock_prompt",
  "vault.code",
]);

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Narrow an inbound server request to a vault prompt, or null. */
export function parseVaultPrompt(request: ServerRequest): VaultPrompt | null {
  if (!VAULT_METHODS.has(request.method)) return null;
  const p = request.params ?? {};
  const origin = str(p.origin);
  const backend = str(p.backend);
  return {
    id: request.id,
    method: request.method as VaultPromptMethod,
    origin,
    site: str(p.site) || origin,
    backend,
    displayName: str(p.display_name) || backend,
    hint: str(p.hint),
    respond: request.respond,
  };
}

/**
 * The `value` for a submitted prompt. Save-login requires both fields
 * (the gateway discards a payload without a password); unlock/code pass
 * the entered string through untouched.
 */
export function vaultAnswerValue(
  prompt: VaultPrompt,
  fields: { identifier?: string; password?: string; value?: string },
): string {
  if (prompt.method === "vault.save_login") {
    return JSON.stringify({
      identifier: (fields.identifier ?? "").trim(),
      password: fields.password ?? "",
    });
  }
  return fields.value ?? "";
}

/** Cancel/decline answer: empty value, as Desktop sends on dialog close. */
export const VAULT_CANCEL_VALUE = "";

/**
 * A `ServerRequestHandler` claiming only vault prompts. Returning false
 * for everything else preserves the channel's existing decline
 * (`-32601`) for methods this dashboard does not answer.
 */
export function createVaultPromptHandler(
  onPrompt: (prompt: VaultPrompt) => void,
): ServerRequestHandler {
  return (request) => {
    const prompt = parseVaultPrompt(request);
    if (!prompt) return false;
    onPrompt(prompt);
    return true;
  };
}
