import { describe, expect, it } from "vitest";

import {
  lockedSources,
  loginsForOrigin,
  pageOrigin,
  type VaultLogin,
  type VaultSource,
} from "./talos-vault-picker";

const login = (over: Partial<VaultLogin>): VaultLogin => ({
  backend: "local",
  id: "1",
  kind: "login",
  label: "Example",
  origin: "https://example.com",
  ...over,
});

describe("pageOrigin", () => {
  it("normalizes default ports and case", () => {
    expect(pageOrigin("https://Example.com:443/login")).toBe("https://example.com");
    expect(pageOrigin("http://127.0.0.1:9119/x")).toBe("http://127.0.0.1:9119");
  });

  it("rejects non-http(s) and blank", () => {
    expect(pageOrigin("file:///etc/passwd")).toBeNull();
    expect(pageOrigin("javascript:alert(1)")).toBeNull();
    expect(pageOrigin("")).toBeNull();
    expect(pageOrigin(null)).toBeNull();
    expect(pageOrigin(undefined)).toBeNull();
  });
});

describe("loginsForOrigin", () => {
  it("matches exact origin only", () => {
    const items = [
      login({ id: "a" }),
      login({ id: "b", origin: "https://sub.example.com" }),
      login({ id: "c", origin: "https://other.example" }),
      login({ id: "d", kind: "payment" }),
    ];
    expect(loginsForOrigin(items, "https://example.com").map((i) => i.id)).toEqual(["a"]);
  });

  it("honors allowed_origins", () => {
    const items = [
      login({ id: "a", origin: null, allowed_origins: ["https://example.com"] }),
    ];
    expect(loginsForOrigin(items, "https://example.com")).toHaveLength(1);
    expect(loginsForOrigin(items, "https://evil.example")).toHaveLength(0);
  });
});

describe("lockedSources", () => {
  const source = (over: Partial<VaultSource>): VaultSource => ({
    display_name: "Manager",
    enabled: true,
    installed: true,
    name: "manager",
    needs_unlock: true,
    unlocked: false,
    ...over,
  });

  it("keeps only enabled, installed, locked managers", () => {
    const sources = [
      source({ name: "locked" }),
      source({ name: "open", unlocked: true }),
      source({ name: "off", enabled: false }),
      source({ name: "missing", installed: false }),
      source({ name: "local", needs_unlock: false }),
    ];
    expect(lockedSources(sources).map((s) => s.name)).toEqual(["locked"]);
  });
});
