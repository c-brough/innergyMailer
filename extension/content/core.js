/* InnerCider — content script core
 *
 * Shared namespace for all Innergy content-script features. Loaded first (see
 * manifest.json content_scripts order); every feature file attaches to
 * `window.InnerCider` instead of keeping its own IIFE-local globals, so
 * features can share the Innergy access layer and register with the single
 * SPA-aware bootstrap observer (bootstrap.js).
 *
 * MV3 content scripts can't cleanly ES-`import` a shared module without a
 * bundler, so this uses the standard no-build equivalent: ordered files in
 * the manifest, sharing one global namespace. See ARCHITECTURE.md — this
 * converts to real `import`s 1:1 whenever a bundler is introduced.
 */

(() => {
  "use strict";

  if (window.InnerCider) return; // already initialized (re-injection guard)

  const features = [];

  function log(text, data) {
    console.log("[InnerCider]", text, data || "");
  }

  function warn(text, data) {
    console.warn("[InnerCider]", text, data || "");
  }

  // ---- Shared Innergy access layer -------------------------------------------
  // Every feature that needs PO or other data from Innergy should
  // go through here rather than re-implementing its own fetch/query logic.

  function getPoId() {
    const m = location.hash.match(/purchaseOrders\/([0-9a-f-]+)/i);
    return m ? m[1] : null;
  }

  // Run one of Innergy's own queries against the session the user already has.
  // GET carries the query in the URL; POST is for the grid-style queries that
  // take DevExtreme LoadOptions. Resolves to null on any problem — callers
  // decide what a missing answer means.
  async function runQuery(query, { method = "GET" } = {}) {
    try {
      const resp =
        method === "POST"
          ? await fetch("https://app.innergy.com/query/run", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(query),
            })
          : await fetch(
              "https://app.innergy.com/query/run?query=" + encodeURIComponent(JSON.stringify(query)),
              { credentials: "include" }
            );
      if (!resp.ok) {
        warn(`query ${query.$type} failed: HTTP ${resp.status}`);
        return null;
      }
      return await resp.json();
    } catch (e) {
      warn(`query ${query.$type} threw:`, e);
      return null;
    }
  }

  // Fetch the files attached to this PO via the same API the Files tab uses.
  // Returns [{ name, url, flag }] for real files (folders and entries without a
  // download URL are skipped). `flag` is the innergyEmailAttach custom field
  // value ("yes" | "no" | "" if unset). Resolves to [] on any problem.
  async function fetchPoFiles() {
    const poId = getPoId();
    if (!poId) return [];
    const query = JSON.stringify({
      PurchaseOrderId: poId,
      $type: "PurchaseOrderAttachmentsQuery",
    });
    const url = "https://app.innergy.com/query/run?query=" + encodeURIComponent(query);
    try {
      const resp = await fetch(url, { credentials: "include" });
      if (!resp.ok) return [];
      const json = await resp.json();
      return (json.data || [])
        .filter((it) => it && it.IsFolder === false && it.Name && it.Name.Url)
        .map((it) => ({
          name: (it.Name.DisplayName || it.Name.Title || "attachment").trim(),
          url: it.Name.Url,
          flag: String((it.CustomFields && it.CustomFields.innergyEmailAttach) || "")
            .trim()
            .toLowerCase(),
        }));
    } catch (e) {
      warn("Could not fetch PO files:", e);
      return [];
    }
  }

  // Innergy stores notes as HTML. Email bodies are plain text, so convert:
  // turn block/break tags into newlines, then take textContent. Parsed via
  // DOMParser (never inserted into the page), so nothing in the note executes.
  function htmlToText(html) {
    if (!html) return "";
    const withBreaks = String(html)
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/\s*(p|div|li|tr|h[1-6])\s*>/gi, "\n");
    let text = "";
    try {
      text = new DOMParser().parseFromString(withBreaks, "text/html").body.textContent || "";
    } catch (e) {
      text = withBreaks.replace(/<[^>]*>/g, "");
    }
    return text
      .replace(/ /g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // The PO's vendor-facing notes (the ones meant for the supplier), as plain
  // text. Not the internal receivingNotes. "" when absent or unavailable.
  async function fetchPoNotes() {
    const poId = getPoId();
    if (!poId) return "";
    const data = await runQuery({ PurchaseOrderId: poId, $type: "PurchaseOrderDetailsQuery" });
    return data ? htmlToText(data.vendorNotes || "") : "";
  }

  // ---- Feature registry -------------------------------------------------------
  // Each feature file calls InnerCider.registerFeature({ id, mount }). `mount()`
  // must be cheap and idempotent — it runs on every SPA navigation/DOM mutation
  // (see bootstrap.js) and once on initial load. See docs/adding-a-feature.md.
  function registerFeature(feature) {
    features.push(feature);
  }

  // ---- Theme (follow Innergy's dark mode) -------------------------------------
  // Every injected color is written as `var(--ic-<token>, <light color>)`. The
  // tokens are only defined while Innergy is dark, so light mode renders
  // exactly the original colors and dark mode swaps in the values below.
  // Innergy doesn't document how it marks dark mode, so we look for a "dark"
  // class/attribute on <html>/<body> and, failing that, measure the page's own
  // background behind our UI. Re-checked whenever <html>/<body> attributes or
  // <head> stylesheets change, plus a slow poll as a safety net.
  const DARK_TOKENS = {
    bg: "#1f2329", "bg-2": "#2a2f37", "accent-soft": "#1e2a44", "violet-soft": "#2a2440",
    "danger-soft": "#3a1f22", "ok-soft": "#1c3326", "warn-soft": "#3a321c", "teal-soft": "#173532",
    border: "#3d444f", "accent-border": "#34477a", "violet-border": "#4c3d7a",
    "danger-border": "#6b2c2c", "ok-border": "#2c5a3c",
    fg: "#e6e8eb", "fg-2": "#b3bac5", "fg-3": "#8b94a1", link: "#7aa7ff", "accent-strong": "#b9c8ff",
    danger: "#f87171", ok: "#4ade80", violet: "#c4b5fd", warn: "#fbbf24", teal: "#5eead4",
  };
  const OURS_RE = /^(ic|icn|innercider)-/;
  const DARK_NAME_RE = /(^|[\s_-])dark([\s_-]|$)|dark-?(mode|theme)|theme-?dark/i;
  const themeListeners = [];
  let isDark = false;

  function ensureThemeStyle() {
    if (document.getElementById("ic-theme-style")) return;
    const s = document.createElement("style");
    s.id = "ic-theme-style";
    const vars = Object.entries(DARK_TOKENS).map(([k, v]) => `--ic-${k}:${v}`).join(";");
    const D = 'html[data-ic-theme="dark"] ';
    const roots = ['[id^="ic-"]', '[id^="icn-"]', '[id^="innercider-"]', '[class^="ic-"]', '[class^="icn-"]', '[class^="innercider-"]'];
    const fields = (suffix) => roots.flatMap((r) =>
      ["input:not([type=checkbox]):not([type=radio])", "select", "textarea"].map((f) => D + r + " " + f + suffix)).join(",");
    // Innergy's dark theme restyles every input on the page (dark fill, dark
    // text); give ours readable defaults. Features that style their own fields
    // still override these with their own rules or inline styles.
    s.textContent = `html[data-ic-theme="dark"]{${vars}}
${fields("")}{color-scheme:dark;color:var(--ic-fg);background-color:var(--ic-bg);border-color:var(--ic-border)}
${fields(":disabled")}{color:var(--ic-fg-2);background-color:var(--ic-bg-2)}
${fields("::placeholder")}{color:var(--ic-fg-3);opacity:1}`;
    (document.head || document.documentElement).appendChild(s);
  }

  function isOurs(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (OURS_RE.test(n.id || "")) return true;
      const c = typeof n.className === "string" ? n.className : "";
      if (c && c.split(/\s+/).some((t) => OURS_RE.test(t))) return true;
    }
    return false;
  }

  // Relative luminance of an opaque-enough computed background, else null.
  function bgLuminance(el) {
    const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (a < 0.9) return null;
    const lin = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  // Background behind a viewport point, ignoring our own UI and see-through
  // layers (modal backdrops).
  function luminanceAt(x, y) {
    const stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
    for (const el of stack) {
      if (isOurs(el)) continue;
      const l = bgLuminance(el);
      if (l != null) return l;
    }
    return null;
  }

  function detectDark() {
    const root = document.documentElement, body = document.body;
    for (const el of [root, body]) {
      if (!el) continue;
      const attrs = [el.className, el.getAttribute("data-theme"), el.getAttribute("data-bs-theme"),
        el.getAttribute("theme"), el.getAttribute("data-mode")].filter((v) => typeof v === "string").join(" ");
      if (DARK_NAME_RE.test(attrs)) return true;
    }
    const w = window.innerWidth, h = window.innerHeight;
    const samples = [[w / 2, h / 2], [w * 0.25, h * 0.75], [w * 0.75, h * 0.3], [w / 2, 30]]
      .map(([x, y]) => luminanceAt(x, y)).filter((l) => l != null);
    if (samples.length) return samples.filter((l) => l < 0.2).length > samples.length / 2;
    for (const el of [body, root]) {
      const l = el ? bgLuminance(el) : null;
      if (l != null) return l < 0.2;
    }
    return false;
  }

  function refreshTheme() {
    let dark;
    try { dark = detectDark(); } catch (e) { return; }
    ensureThemeStyle();
    const root = document.documentElement;
    const want = dark ? "dark" : "light";
    if (root.getAttribute("data-ic-theme") !== want) root.setAttribute("data-ic-theme", want);
    if (dark === isDark) return;
    isDark = dark;
    log(`theme: ${want}`);
    for (const fn of themeListeners) { try { fn(dark); } catch (e) { warn("theme listener threw", e); } }
  }

  let themeTimer = null;
  function scheduleThemeCheck() {
    if (themeTimer) return;
    themeTimer = setTimeout(() => { themeTimer = null; refreshTheme(); }, 150);
  }

  function startTheme() {
    refreshTheme();
    const mo = new MutationObserver(scheduleThemeCheck);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-bs-theme", "theme", "data-mode"] });
    if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-bs-theme", "theme", "data-mode"] });
    if (document.head) mo.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "disabled", "media"] });
    setInterval(refreshTheme, 3000);
    window.addEventListener("focus", scheduleThemeCheck);
  }

  // ---- Shared button docks ----------------------------------------------------
  // Work-order action buttons (page-turn meeting, QC photos, …) sit side by side
  // in one centered row instead of each feature positioning its own: a fixed dock
  // along the bottom of a WO grid, and an in-row dock in the WO detail page's
  // Created By / Modified By footer. Features append their button and call
  // pruneDocks() after removing it; a dock with no buttons goes away. Use CSS
  // `order` on the button to fix its place in the row.
  function ensureDockStyle() {
    if (document.getElementById("ic-dock-style")) return;
    const s = document.createElement("style");
    s.id = "ic-dock-style";
    s.textContent = `
#ic-fab-dock{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483600;display:flex;align-items:center;gap:8px}
.ic-detail-dock{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2;display:flex;align-items:center;gap:8px}`;
    (document.head || document.documentElement).appendChild(s);
  }
  function fabDock() {
    let d = document.getElementById("ic-fab-dock");
    if (!d) {
      ensureDockStyle();
      d = document.createElement("div");
      d.id = "ic-fab-dock";
      document.body.appendChild(d);
    }
    return d;
  }
  // `row` is the WO detail footer element (the common ancestor of the Created By
  // and Modified By labels).
  function detailDock(row) {
    let d = row.querySelector(":scope > .ic-detail-dock");
    if (!d) {
      ensureDockStyle();
      if (getComputedStyle(row).position === "static") row.style.position = "relative";
      d = document.createElement("div");
      d.className = "ic-detail-dock";
      row.appendChild(d);
    }
    return d;
  }
  // The WO detail page footer row, or null while it hasn't rendered.
  function detailFooterRow() {
    const spans = [...document.querySelectorAll("span.bold")].filter((s) => /created by:|modified by:/i.test(s.textContent || ""));
    if (spans.length < 2) return null;
    const anc = [];
    for (let p = spans[0]; p; p = p.parentElement) anc.push(p);
    for (let p = spans[1]; p; p = p.parentElement) if (anc.includes(p)) return p;
    return null;
  }
  function pruneDocks() {
    for (const d of document.querySelectorAll("#ic-fab-dock, .ic-detail-dock")) if (!d.children.length) d.remove();
  }

  window.InnerCider = {
    log,
    warn,
    htmlToText,
    ui: { fabDock, detailDock, detailFooterRow, pruneDocks },
    theme: {
      start: startTheme,
      refresh: scheduleThemeCheck,
      isDark: () => isDark,
      onChange: (fn) => themeListeners.push(fn),
    },
    innergy: {
      runQuery,
      getPoId,
      fetchPoFiles,
      fetchPoNotes,
    },
    registerFeature,
    _features: features,
  };
})();
