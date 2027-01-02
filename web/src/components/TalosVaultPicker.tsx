import { useCallback, useEffect, useRef, useState } from "react";
import { KeyRound } from "lucide-react";

import {
  fillSidebarLogin,
  listVaultLogins,
  pageOrigin,
  unlockVaultSource,
  type VaultLogin,
  type VaultSource,
} from "@/lib/talos-vault-picker";
import { configuredSidebarUrl, tauriInvoke } from "@/lib/talos-sidebar";

/** Key button for the Talos native sidebar: fill a saved vault login
 *  into the sidebar page.
 *
 *  Rendered only inside the Tauri shell with a sidebar URL configured
 *  (plain browser: null). Lists logins saved for exactly the sidebar
 *  URL's origin (metadata only); a pick fills via the Rust shell, so
 *  the password never enters dashboard JS. Locked password managers
 *  offer an unlock; the master password is consumed by the unlock
 *  RPC and wiped from state on submit/close. The form is never
 *  submitted — fill only, like Desktop's key button. */
export function TalosVaultPicker() {
  const origin = pageOrigin(configuredSidebarUrl(window.localStorage));
  const [open, setOpen] = useState(false);
  const [logins, setLogins] = useState<VaultLogin[] | null>(null);
  const [locked, setLocked] = useState<VaultSource[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unlockTarget, setUnlockTarget] = useState<VaultSource | null>(null);
  const [masterPassword, setMasterPassword] = useState("");
  // Drop stale list replies when the origin changed mid-load.
  const loadToken = useRef(0);

  const load = useCallback(async () => {
    if (!origin) return;
    const token = ++loadToken.current;
    setLogins(null);
    try {
      const result = await listVaultLogins(origin);
      if (loadToken.current !== token) return;
      setLogins(result.logins);
      setLocked(result.locked);
    } catch {
      if (loadToken.current !== token) return;
      setLogins([]);
      setStatus("Could not load saved logins.");
    }
  }, [origin]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  // A new sidebar origin invalidates the list and any unlock dialog.
  useEffect(() => {
    setOpen(false);
    setLogins(null);
    setUnlockTarget(null);
    setMasterPassword("");
  }, [origin]);

  if (!tauriInvoke() || !origin) return null;

  const closeUnlock = () => {
    setUnlockTarget(null);
    setMasterPassword("");
  };

  const fill = async (login: VaultLogin) => {
    setBusy(true);
    setStatus(null);
    try {
      const result = await fillSidebarLogin(login, origin);
      if (result.success) {
        setStatus(`Filled ${login.label}.`);
        setOpen(false);
      } else if (result.error_type === "unlock_required") {
        setStatus(result.error ?? "Unlock the password manager first.");
        void load();
      } else {
        setStatus(result.error ?? "Vault fill failed.");
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Vault fill failed.");
    } finally {
      setBusy(false);
    }
  };

  const submitUnlock = async () => {
    if (!unlockTarget || !masterPassword) return;
    const target = unlockTarget;
    const password = masterPassword;
    closeUnlock();
    setBusy(true);
    try {
      await unlockVaultSource(target.name, password);
      setStatus(`Unlocked ${target.display_name}.`);
      await load();
    } catch {
      setStatus(`Could not unlock ${target.display_name}.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex shrink-0 flex-col gap-1">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="Fill saved login"
          title={`Fill a saved login for ${origin}`}
          disabled={busy}
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
        >
          <KeyRound className="h-3.5 w-3.5" aria-hidden />
        </button>
        {status ? (
          <p className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
            {status}
          </p>
        ) : null}
      </div>
      {open ? (
        <div className="flex flex-col gap-1 rounded border border-border bg-background p-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">
            Saved logins for {origin}
          </p>
          {logins === null ? (
            <p className="text-[11px] text-muted-foreground">Loading…</p>
          ) : logins.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              No saved login for this site.
            </p>
          ) : (
            logins.map((login) => (
              <button
                key={login.id}
                type="button"
                disabled={busy}
                onClick={() => void fill(login)}
                className="rounded px-1.5 py-1 text-left text-xs hover:bg-muted disabled:opacity-50"
              >
                {login.label}
                {login.identifier ? (
                  <span className="text-muted-foreground"> · {login.identifier}</span>
                ) : null}
              </button>
            ))
          )}
          {locked.map((source) => (
            <button
              key={source.name}
              type="button"
              disabled={busy}
              onClick={() => setUnlockTarget(source)}
              className="rounded px-1.5 py-1 text-left text-xs hover:bg-muted disabled:opacity-50"
            >
              Unlock {source.display_name}…
            </button>
          ))}
        </div>
      ) : null}
      {unlockTarget ? (
        <div className="flex flex-col gap-1 rounded border border-border bg-background p-1.5">
          <label
            htmlFor="talos-vault-unlock"
            className="text-[11px] font-medium text-muted-foreground"
          >
            {unlockTarget.display_name} master password
          </label>
          <div className="flex gap-1">
            <input
              id="talos-vault-unlock"
              type="password"
              autoComplete="current-password"
              value={masterPassword}
              onChange={(e) => setMasterPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitUnlock();
                if (e.key === "Escape") closeUnlock();
              }}
              className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-1 text-xs"
            />
            <button
              type="button"
              disabled={busy || !masterPassword}
              onClick={() => void submitUnlock()}
              className="shrink-0 rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
            >
              Unlock
            </button>
            <button
              type="button"
              onClick={closeUnlock}
              className="shrink-0 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
