import { describe, expect, it } from "vitest";

import {
  configuredSidebarUrl,
  normalizeSidebarUrl,
  setConfiguredSidebarUrl,
  sidebarRect,
  TALOS_SIDEBAR_URL_KEY,
  tauriInvoke,
} from "./talos-sidebar";

describe("talos sidebar bridge guards", () => {
  it("returns null invoke in a plain browser (no __TAURI__)", () => {
    expect(tauriInvoke({} as Window)).toBeNull();
    expect(tauriInvoke({ __TAURI__: {} } as unknown as Window)).toBeNull();
  });

  it("returns the invoke fn inside Tauri", () => {
    const invoke = () => Promise.resolve();
    const win = { __TAURI__: { core: { invoke } } } as unknown as Window;
    expect(tauriInvoke(win)).toBe(invoke);
  });

  it("reads the configured sidebar URL, null when unset/blank", () => {
    const store = (v: string | null) => ({
      getItem: (k: string) => (k === TALOS_SIDEBAR_URL_KEY ? v : null),
    });
    expect(configuredSidebarUrl(store(" https://example.com "))).toBe(
      "https://example.com",
    );
    expect(configuredSidebarUrl(store(""))).toBeNull();
    expect(configuredSidebarUrl(store(null))).toBeNull();
    expect(configuredSidebarUrl(null)).toBeNull();
  });

  it("maps the element rect to logical pixels", () => {
    const el = {
      getBoundingClientRect: () =>
        ({ left: 10.4, top: 20.6, width: 255.5, height: 300.2 }) as DOMRect,
    };
    expect(sidebarRect(el)).toEqual({ x: 10, y: 21, width: 256, height: 300 });
  });
});

describe("talos sidebar URL settings", () => {
  it("normalizes http(s) URLs and rejects everything else", () => {
    expect(normalizeSidebarUrl(" https://example.com/path ")).toBe(
      "https://example.com/path",
    );
    expect(normalizeSidebarUrl("http://localhost:3000")).toBe(
      "http://localhost:3000/",
    );
    expect(normalizeSidebarUrl("")).toBeNull();
    expect(normalizeSidebarUrl("example.com")).toBeNull();
    expect(normalizeSidebarUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeSidebarUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeSidebarUrl("data:text/html,hi")).toBeNull();
  });

  it("persists a valid URL, clears on blank, keeps old value on invalid", () => {
    const data = new Map<string, string>();
    const storage = {
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    expect(setConfiguredSidebarUrl(storage, "https://example.com")).toEqual({
      ok: true,
      url: "https://example.com/",
    });
    expect(data.get(TALOS_SIDEBAR_URL_KEY)).toBe("https://example.com/");

    const bad = setConfiguredSidebarUrl(storage, "javascript:alert(1)");
    expect(bad.ok).toBe(false);
    expect(data.get(TALOS_SIDEBAR_URL_KEY)).toBe("https://example.com/");

    expect(setConfiguredSidebarUrl(storage, "  ")).toEqual({
      ok: true,
      url: null,
    });
    expect(data.has(TALOS_SIDEBAR_URL_KEY)).toBe(false);
  });
});
