// Talos sidebar bridge demo — vanilla JS, no dependencies.
//
// The sidebar pane is a native child webview positioned by Rust, not an
// iframe. This page owns the layout box; whenever the box moves or
// resizes (divider drag, window resize) it tells Rust via Tauri invoke
// so the child webview stays glued to the box. That layout sync is the
// key risk of the Electron -> Tauri revamp; this page exists to prove it.
//
// In a plain browser (no window.__TAURI__) every call is a graceful
// no-op and the placeholder box just shows where the pane would be.

(function () {
  "use strict";

  var invoke =
    window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
  var inTauri = typeof invoke === "function";

  var box = document.getElementById("sidebar-box");
  var divider = document.getElementById("divider");
  var status = document.getElementById("status");
  var urlInput = document.getElementById("url");
  var openBtn = document.getElementById("open");
  var closeBtn = document.getElementById("close");

  var sidebarOpen = false;

  function log(msg) {
    status.textContent = msg;
  }

  // The main webview fills the window at (0,0), so viewport coordinates
  // are the window's logical coordinates Rust expects. Do NOT multiply
  // by devicePixelRatio — Tauri positions are logical pixels.
  function boxRect() {
    var r = box.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.max(0, Math.round(r.width)),
      height: Math.max(0, Math.round(r.height)),
    };
  }

  function call(cmd, args) {
    if (!inTauri) {
      log(cmd + " (no-op: not running in Tauri) " + JSON.stringify(args));
      return Promise.resolve();
    }
    return invoke(cmd, args).catch(function (e) {
      log(cmd + " failed: " + e);
    });
  }

  function openSidebar() {
    var rect = boxRect();
    rect.url = urlInput.value.trim() || "https://example.com";
    return call("open_sidebar", rect).then(function () {
      sidebarOpen = true;
      box.classList.add("open");
      log("sidebar open: " + rect.url + " @ " + JSON.stringify(boxRect()));
    });
  }

  function closeSidebar() {
    return call("close_sidebar", {}).then(function () {
      sidebarOpen = false;
      box.classList.remove("open");
      log("sidebar closed");
    });
  }

  // Sync the child webview to the box. During a drag we fire at most
  // once per animation frame (smooth tracking), plus one debounced
  // final sync after movement stops (exact resting position).
  var rafPending = false;
  var debounceTimer = null;
  function syncSidebar() {
    if (!sidebarOpen) return;
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(function () {
        rafPending = false;
        call("resize_sidebar", boxRect());
      });
    }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () {
      call("resize_sidebar", boxRect()).then(function () {
        log("sidebar synced @ " + JSON.stringify(boxRect()));
      });
    }, 80);
  }

  // Divider drag: sidebar is on the right, drag left/right to resize.
  var dragging = false;
  divider.addEventListener("pointerdown", function (e) {
    dragging = true;
    divider.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  divider.addEventListener("pointermove", function (e) {
    if (!dragging) return;
    var width = window.innerWidth - e.clientX - divider.offsetWidth / 2;
    width = Math.min(Math.max(width, 160), window.innerWidth - 240);
    box.style.width = width + "px";
    syncSidebar();
  });
  divider.addEventListener("pointerup", function () {
    dragging = false;
    syncSidebar();
  });

  // Window resize / any other layout change of the box.
  window.addEventListener("resize", syncSidebar);
  if (window.ResizeObserver) {
    new ResizeObserver(syncSidebar).observe(box);
  }

  openBtn.addEventListener("click", openSidebar);
  closeBtn.addEventListener("click", closeSidebar);

  log(
    inTauri
      ? "running in Tauri — opening sidebar…"
      : "plain browser: bridge calls are no-ops, drag the divider to see the box track"
  );
  if (inTauri) openSidebar();
})();
