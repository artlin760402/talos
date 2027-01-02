import { useEffect, useRef, useState } from "react";

import { PluginSlot } from "@/plugins";
import { TalosSidebarUrlSettings } from "@/components/TalosSidebarUrlSettings";
import { attachTalosSidebar, tauriInvoke } from "@/lib/talos-sidebar";

/** The `sidebar` slot renders only when `layoutVariant === "cockpit"`
 *  (documented in extending-the-dashboard.md). Extracted so the rule is
 *  testable without mounting the full App shell.
 *
 *  Talos: inside the Tauri shell with `talos-sidebar-url` configured,
 *  this box hosts the native child-webview sidebar (Rust-positioned,
 *  synced on layout change) instead of iframe/plugin content, with a
 *  settings bar above it to set/clear the URL. In a plain browser
 *  the plugin slot renders exactly as before. */
export function CockpitSidebarSlot({ layoutVariant }: { layoutVariant: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  // Bump on URL save/clear so the pane detaches and re-attaches.
  const [urlVersion, setUrlVersion] = useState(0);

  useEffect(() => {
    if (layoutVariant !== "cockpit" || !boxRef.current) return;
    const detach = attachTalosSidebar(boxRef.current);
    return detach ?? undefined;
  }, [layoutVariant, urlVersion]);

  if (layoutVariant !== "cockpit") return null;
  if (!tauriInvoke()) {
    return (
      <div ref={boxRef} className="min-h-0 shrink-0 overflow-hidden">
        <PluginSlot name="sidebar" />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 shrink-0 flex-col overflow-hidden">
      <TalosSidebarUrlSettings onChange={() => setUrlVersion((v) => v + 1)} />
      <div ref={boxRef} className="min-h-0 flex-1 overflow-hidden">
        <PluginSlot name="sidebar" />
      </div>
    </div>
  );
}
