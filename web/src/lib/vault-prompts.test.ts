import { describe, expect, it, vi } from "vitest";

import type { ServerRequest } from "@hermes/shared";

import {
  createVaultPromptHandler,
  parseVaultPrompt,
  vaultAnswerValue,
  VAULT_CANCEL_VALUE,
} from "./vault-prompts";

function request(
  method: string,
  params: Record<string, unknown> = {},
): ServerRequest {
  return { id: "srq-1", method, params, respond: vi.fn(), fail: vi.fn() };
}

describe("parseVaultPrompt", () => {
  it("parses save_login with site fallback to origin", () => {
    const prompt = parseVaultPrompt(
      request("vault.save_login", { origin: "https://example.com" }),
    );
    expect(prompt?.method).toBe("vault.save_login");
    expect(prompt?.origin).toBe("https://example.com");
    expect(prompt?.site).toBe("https://example.com");
  });

  it("parses unlock_prompt display name fallback to backend", () => {
    const prompt = parseVaultPrompt(
      request("vault.unlock_prompt", { backend: "bitwarden" }),
    );
    expect(prompt?.displayName).toBe("bitwarden");
  });

  it("parses code with hint", () => {
    const prompt = parseVaultPrompt(
      request("vault.code", { site: "example.com", hint: "a***@x.com" }),
    );
    expect(prompt?.site).toBe("example.com");
    expect(prompt?.hint).toBe("a***@x.com");
  });

  it("ignores non-vault methods and non-string params", () => {
    expect(parseVaultPrompt(request("clarify", {}))).toBeNull();
    const prompt = parseVaultPrompt(
      request("vault.save_login", { origin: 42, site: null }),
    );
    expect(prompt?.origin).toBe("");
    expect(prompt?.site).toBe("");
  });
});

describe("vaultAnswerValue", () => {
  it("save_login sends identifier+password JSON, identifier trimmed", () => {
    const prompt = parseVaultPrompt(
      request("vault.save_login", { origin: "https://example.com" }),
    )!;
    const value = vaultAnswerValue(prompt, {
      identifier: "  user@example.com ",
      password: "s3cret",
    });
    expect(JSON.parse(value)).toEqual({
      identifier: "user@example.com",
      password: "s3cret",
    });
  });

  it("unlock and code pass the raw value through", () => {
    const unlock = parseVaultPrompt(
      request("vault.unlock_prompt", { backend: "bitwarden" }),
    )!;
    expect(vaultAnswerValue(unlock, { value: "master" })).toBe("master");
    const code = parseVaultPrompt(request("vault.code", {}))!;
    expect(vaultAnswerValue(code, { value: "123456" })).toBe("123456");
  });

  it("cancel is the empty value", () => {
    expect(VAULT_CANCEL_VALUE).toBe("");
  });
});

describe("createVaultPromptHandler", () => {
  it("claims vault prompts and declines everything else", () => {
    const onPrompt = vi.fn();
    const handler = createVaultPromptHandler(onPrompt);
    expect(handler(request("vault.save_login", { origin: "o" }))).toBe(true);
    expect(onPrompt).toHaveBeenCalledOnce();
    expect(handler(request("sudo", {}))).toBe(false);
    expect(onPrompt).toHaveBeenCalledOnce();
  });

  it("respond carries the Desktop { value } shape", () => {
    const req = request("vault.save_login", { origin: "https://x.test" });
    const handler = createVaultPromptHandler((prompt) => {
      prompt.respond({
        value: vaultAnswerValue(prompt, {
          identifier: "u",
          password: "p",
        }),
      });
    });
    handler(req);
    expect(req.respond).toHaveBeenCalledWith({
      value: JSON.stringify({ identifier: "u", password: "p" }),
    });
  });
});
