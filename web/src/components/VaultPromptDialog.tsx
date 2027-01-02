/**
 * Vault prompt modal for the Talos dashboard: save-login, unlock, and
 * one-time-code cards answering the gateway's `vault.*` server requests,
 * mirroring Hermes Desktop's prompt overlays.
 *
 * The entered secret lives only in this component's state, is sent once
 * in the response frame, and is cleared on submit, cancel, and whenever
 * the prompt changes. It is never logged or persisted.
 */

import { Button } from "@nous-research/ui/ui/components/button";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  vaultAnswerValue,
  VAULT_CANCEL_VALUE,
  type VaultPrompt,
} from "@/lib/vault-prompts";
import { cn, themedBody } from "@/lib/utils";

const COPY = {
  "vault.save_login": {
    title: (p: VaultPrompt) => `Save login for ${p.site || "this site"}?`,
    description: (p: VaultPrompt) =>
      `The agent needs credentials for ${p.origin || p.site}. They are saved to the vault and filled into the page; the password is never shown to the model.`,
    submit: "Save & fill",
  },
  "vault.unlock_prompt": {
    title: (p: VaultPrompt) => `Unlock ${p.displayName || "password manager"}`,
    description: () =>
      "Enter the master password to unlock the vault for this session.",
    submit: "Unlock",
  },
  "vault.code": {
    title: (p: VaultPrompt) =>
      `One-time code${p.site ? ` for ${p.site}` : ""}`,
    description: (p: VaultPrompt) =>
      p.hint
        ? `Enter the code sent to ${p.hint}.`
        : "Enter the one-time code for this sign-in.",
    submit: "Submit code",
  },
} as const;

export function VaultPromptDialog({
  prompt,
  onDone,
}: {
  prompt: VaultPrompt | null;
  /** Called after the prompt is answered (submit or cancel). */
  onDone: (prompt: VaultPrompt) => void;
}) {
  const [identifier, setIdentifier] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Fresh fields per prompt; a queued next prompt never inherits a secret.
  useEffect(() => {
    setIdentifier("");
    setSecret("");
    setError(null);
    if (prompt) {
      dialogRef.current
        ?.querySelector<HTMLInputElement>("input")
        ?.focus();
    }
  }, [prompt?.id]);

  if (!prompt) return null;
  const copy = COPY[prompt.method];
  const isSaveLogin = prompt.method === "vault.save_login";
  const canSubmit = isSaveLogin
    ? Boolean(identifier.trim()) && Boolean(secret)
    : Boolean(secret);

  const answer = (value: string) => {
    // respond() returns false when nothing was sent (socket down); keep
    // the card up so the answer can still go out after a reconnect.
    if (prompt.respond({ value }) === false) {
      setError("Gateway disconnected — answer not sent. Try again.");
      return;
    }
    setIdentifier("");
    setSecret("");
    onDone(prompt);
  };

  const cancel = () => answer(VAULT_CANCEL_VALUE);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="vault-prompt-title"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-background/85 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) cancel();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className={cn(
          themedBody,
          "relative w-full max-w-md border border-border bg-card shadow-2xl",
        )}
      >
        <div className="border-b border-border p-4">
          <h2 id="vault-prompt-title" className="text-sm font-semibold">
            {copy.title(prompt)}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {copy.description(prompt)}
          </p>
        </div>
        <form
          className="grid gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit) {
              answer(
                vaultAnswerValue(prompt, {
                  identifier,
                  password: secret,
                  value: secret,
                }),
              );
            }
          }}
        >
          {isSaveLogin && (
            <label className="grid gap-1 text-xs font-medium">
              Username or email
              <input
                autoComplete="username"
                autoFocus
                className="border border-border bg-background px-2 py-1.5 text-sm"
                onChange={(e) => setIdentifier(e.target.value)}
                value={identifier}
              />
            </label>
          )}
          <label className="grid gap-1 text-xs font-medium">
            {prompt.method === "vault.code"
              ? "One-time code"
              : prompt.method === "vault.unlock_prompt"
                ? "Master password"
                : "Password"}
            <input
              autoComplete={
                prompt.method === "vault.code"
                  ? "one-time-code"
                  : "current-password"
              }
              autoFocus={!isSaveLogin}
              className="border border-border bg-background px-2 py-1.5 text-sm"
              onChange={(e) => setSecret(e.target.value)}
              type={prompt.method === "vault.code" ? "text" : "password"}
              value={secret}
            />
          </label>
          {error && <p className="text-xs text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button onClick={cancel} outlined type="button">
              Cancel
            </Button>
            <Button disabled={!canSubmit} type="submit">
              {copy.submit}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
