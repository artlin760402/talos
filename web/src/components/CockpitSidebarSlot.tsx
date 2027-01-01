import { useEffect, useRef } from "react";

import { PluginSlot } from "@/plugins";
import { attachTalosSidebar } from "@/lib/talos-sidebar";

/** The `sidebar` slot renders only when `layoutVariant === "cockpit"`
 *  (documented in extending-the-dashboard.md). Extracted so the rule is
 *  testable without mounting the full App shell.
 *
 *  Talos: inside the Tauri shell with `talos-sidebar-url` configured,
 *  this box hosts the native child-webview sidebar (Rust-positioned,
 *  synced on layout change) instead of iframe/plugin content. In a
 *  plain browser the plugin slot renders exactly as before. */
export function CockpitSidebarSlot({ layoutVariant }: { layoutVariant: string }) {
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (layoutVariant !== "cockpit" || !boxRef.current) return;
    const detach = attachTalosSidebar(boxRef.current);
    return detach ?? undefined;
  }, [layoutVariant]);

  if (layoutVariant !== "cockpit") return null;
  return (
    <div ref={boxRef} className="min-h-0 shrink-0 overflow-hidden">
      <PluginSlot name="sidebar" />
    </div>
  );
}
