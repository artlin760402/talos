import { useState } from "react";

import {
  configuredSidebarUrl,
  setConfiguredSidebarUrl,
  tauriInvoke,
} from "@/lib/talos-sidebar";
import { TalosVaultPicker } from "@/components/TalosVaultPicker";

/** Settings bar for the Talos native sidebar URL.
 *
 *  Rendered only inside the Tauri shell (plain browser: null, the
 *  dashboard is unchanged). Sits above the sidebar box, outside the
 *  native child-webview rect, so it stays clickable while the pane
 *  is open. Saving/clearing persists to localStorage and notifies
 *  the parent to re-attach the pane. */
export function TalosSidebarUrlSettings({
  onChange,
}: {
  onChange: () => void;
}) {
  const [value, setValue] = useState(
    () => configuredSidebarUrl(window.localStorage) ?? "",
  );
  const [error, setError] = useState<string | null>(null);

  if (!tauriInvoke()) return null;

  const save = () => {
    const result = setConfiguredSidebarUrl(window.localStorage, value);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setValue(result.url ?? "");
    onChange();
  };

  const clear = () => {
    const result = setConfiguredSidebarUrl(window.localStorage, "");
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setValue("");
    onChange();
  };

  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border px-2 py-1.5">
      <label
        htmlFor="talos-sidebar-url"
        className="text-[11px] font-medium text-muted-foreground"
      >
        Talos sidebar URL
      </label>
      <div className="flex gap-1">
        <input
          id="talos-sidebar-url"
          type="url"
          inputMode="url"
          placeholder="https://example.com"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
          className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-1 text-xs"
        />
        <button
          type="button"
          onClick={save}
          className="shrink-0 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
        >
          Save
        </button>
        <button
          type="button"
          onClick={clear}
          className="shrink-0 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
        >
          Clear
        </button>
      </div>
      {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
      <TalosVaultPicker />
    </div>
  );
}
