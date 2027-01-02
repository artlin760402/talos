/** Talos native sidebar bridge.
 *
 * When the dashboard runs inside the Talos Tauri shell
 * (`window.__TAURI__` present, `withGlobalTauri` on) and a sidebar URL
 * is configured (`localStorage["talos-sidebar-url"]`, settable from
 * the settings bar in CockpitSidebarSlot), the cockpit sidebar pane
 * is a native child webview positioned by Rust via the
 * `open_sidebar` / `resize_sidebar` / `close_sidebar` commands —
 * not an iframe, so no X-Frame-Options/CSP sandbox limits.
 *
 * In a plain browser, or with no URL configured, every call is a
 * no-op and the existing plugin slot renders exactly as before.
 */

export interface SidebarRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

interface TauriGlobal {
  core?: { invoke?: TauriInvoke };
}

export const TALOS_SIDEBAR_URL_KEY = "talos-sidebar-url";

export function tauriInvoke(win: Window = window): TauriInvoke | null {
  const tauri = (win as Window & { __TAURI__?: TauriGlobal }).__TAURI__;
  return typeof tauri?.core?.invoke === "function" ? tauri.core.invoke : null;
}

export function configuredSidebarUrl(
  storage: Pick<Storage, "getItem"> | null | undefined,
): string | null {
  try {
    const url = storage?.getItem(TALOS_SIDEBAR_URL_KEY)?.trim();
    return url ? url : null;
  } catch {
    return null;
  }
}

/** Validate a user-entered sidebar URL. Only http(s) — the native
 *  pane must never be pointed at file:/javascript:/data: URLs.
 *  Returns the normalized URL, or null when invalid/blank. */
export function normalizeSidebarUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

export type SetSidebarUrlResult =
  | { ok: true; url: string | null }
  | { ok: false; error: string };

/** Persist (or, for blank input, clear) the sidebar URL. */
export function setConfiguredSidebarUrl(
  storage: Pick<Storage, "setItem" | "removeItem">,
  raw: string,
): SetSidebarUrlResult {
  if (!raw.trim()) {
    try {
      storage.removeItem(TALOS_SIDEBAR_URL_KEY);
    } catch {
      return { ok: false, error: "Could not clear the saved URL." };
    }
    return { ok: true, url: null };
  }
  const url = normalizeSidebarUrl(raw);
  if (!url) return { ok: false, error: "Enter a valid http(s) URL." };
  try {
    storage.setItem(TALOS_SIDEBAR_URL_KEY, url);
  } catch {
    return { ok: false, error: "Could not save the URL." };
  }
  return { ok: true, url };
}

/** Viewport rect in logical pixels — what Rust expects. Do NOT scale
 *  by devicePixelRatio; Tauri positions are logical. */
export function sidebarRect(el: Pick<Element, "getBoundingClientRect">): SidebarRect {
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.max(0, Math.round(r.width)),
    height: Math.max(0, Math.round(r.height)),
  };
}

/** Attach the native sidebar to `el`. Returns a detach function, or
 *  null when not running in Tauri / no URL configured (browser path:
 *  caller keeps rendering the plugin slot untouched). */
export function attachTalosSidebar(el: HTMLElement): (() => void) | null {
  const invoke = tauriInvoke();
  const url = configuredSidebarUrl(window.localStorage);
  if (!invoke || !url) return null;

  let open = false;
  let rafPending = false;
  let debounce: ReturnType<typeof setTimeout> | null = null;

  const sync = () => {
    if (!open) return;
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        void invoke("resize_sidebar", { ...sidebarRect(el) }).catch(() => {});
      });
    }
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      void invoke("resize_sidebar", { ...sidebarRect(el) }).catch(() => {});
    }, 80);
  };

  void invoke("open_sidebar", { url, ...sidebarRect(el) })
    .then(() => {
      open = true;
      sync();
    })
    .catch(() => {});

  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
  observer?.observe(el);
  window.addEventListener("resize", sync);
  // Layout shifts that move the box without resizing it (sidebar
  // collapse animates width; scroll/route changes move it) — a light
  // interval keeps the pane glued without a MutationObserver web.
  const interval = setInterval(sync, 500);

  return () => {
    observer?.disconnect();
    window.removeEventListener("resize", sync);
    clearInterval(interval);
    if (debounce) clearTimeout(debounce);
    open = false;
    void invoke("close_sidebar", {}).catch(() => {});
  };
}
