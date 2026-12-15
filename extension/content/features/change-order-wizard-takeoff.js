/* InnerCider — Quick Change Order wizard: takeoff-page orchestrator (Phase 2)
 *
 * Runs on a /Takeoff/<takeoffId> page. When the CO-page wizard commits, it stores
 * a job in chrome.storage (`coCommitJobs[takeoffId]`) and opens the takeoff. This
 * script picks up that job and creates the real records via the Takeoff API —
 * through the MAIN-world bridge (change-order-wizard-takeoff-main.js), which holds
 * the captured headers and open sheetId.
 *
 * Per the verified recipe (see innergy-changeorder-takeoff-api memory):
 *   • resolve ids: origin by name, location layer (type 2), cost layer (type 4 for
 *     this origin), sheetId (from the bridge);
 *   • per location: LocationDefinitionCreate + LocationCreate (synthetic rect);
 *   • per product: attach → read props → EditCommonProperties (name, dims x/y/z=1,
 *     taxRegulationsType 5 so it's ready to draw) → price → CostObjectCreate
 *     (rect inside the location rect, activeBidOriginId = origin).
 * On success it marks the CO's wizard items committed (coWizard) and removes the
 * job. It does NOT recalc yet — the CO total updates after the takeoff recalc
 * (Phase 3); a note tells the user. No geometry drawing is required.
 */

(() => {
  "use strict";

  const IC = window.InnerCider;
  const TK_RE = /\/Takeoff\/([0-9a-fA-F-]{36})/;
  const FONT = "'Trebuchet MS', 'Lucida Sans Unicode', 'Lucida Grande', 'Lucida Sans', Arial, sans-serif";

  function takeoffId() { const m = location.pathname.match(TK_RE); return m ? m[1] : null; }

  // ---- bridge to MAIN world --------------------------------------------------
  const pending = new Map();
  let seq = 0;
  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    const m = ev.data;
    if (!m || m.source !== "ic-cow-main") return;
    const cb = pending.get(m.requestId);
    if (cb) { pending.delete(m.requestId); cb(m); }
  });
  function bridge(type, extra, timeout) {
    return new Promise((res) => {
      const requestId = "r" + (++seq);
      pending.set(requestId, res);
      window.postMessage(Object.assign({ source: "ic-cow", type, requestId }, extra), location.origin);
      setTimeout(() => { if (pending.has(requestId)) { pending.delete(requestId); res({ timeout: true }); } }, timeout || 25000);
    });
  }
  const bridgeState = () => bridge("STATE", {}, 5000);
  const q = (body) => bridge("RUN", { kind: "query", body }).then((r) => (r && r.ok ? r.data : null));
  const cmd = (body) => bridge("RUN", { kind: "command", body });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16); }));
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const ok = (r) => r && r.ok && r.data && r.data.outcomeType === 0;
  const desc = (r) => {
    if (r && r.data) { const m = r.data.messages && r.data.messages[0] && r.data.messages[0].message; return m || r.data.outcomeDescription || "failed"; }
    return (r && r.error) || (r && r.timeout ? "timed out" : "failed");
  };
  const money = (v) => ({ value: Number(v) || 0, currencyCode: "USD", $type: "m" });

  // ---- storage helpers -------------------------------------------------------
  const get = (key) => new Promise((res) => { try { chrome.storage.local.get(key, (d) => res(d ? d[key] : undefined)); } catch (e) { res(undefined); } });
  const set = (obj) => new Promise((res) => { try { chrome.storage.local.set(obj, res); } catch (e) { res(); } });

  // ---- geometry (synthetic rectangles on the open sheet) ---------------------
  // New locations go in a column FAR to the left of the blueprint (empty space),
  // as small stacked rects — a location rectangle that overlaps a product already
  // belonging to another location is rejected ("Product intersects multiple
  // Locations"). Blueprints live in positive coordinates, so a large negative X is
  // reliably clear, and size doesn't affect a fixed-price product's cost. Each
  // product's cost object is a tiny rect nested inside its own location rect.
  const COL_X = -1000; // proven within the canvas and clear of (positive-coord) content
  // Placement layout, set per run by `setPlacement`. Each location gets its own
  // 90×90 cell; `cellRect` maps a flat cell index to a distinct, non-overlapping
  // rect, stepping down rows then across columns. If a cell is already occupied,
  // placement retries the next free cell. Product cost objects nest inside the
  // location's *actual* placed rect.
  //  • Existing (user) sheet: a far-NEGATIVE-X column, clear of positive-coord
  //    blueprint content.
  //  • New uploaded (blank) sheet: a tidy positive column inside the sheet bounds,
  //    so the line items are visible on the sheet.
  let PLACE = { x0: COL_X, y0: 100, colStep: -160, rows: 40, rowStep: 140 };
  function setPlacement(sheet) {
    if (sheet && sheet.source === "upload" && sheet.width > 200 && sheet.height > 300) {
      const rows = Math.max(1, Math.floor((sheet.height - 120) / 140));
      PLACE = { x0: 40, y0: 40, colStep: 140, rows, rowStep: 140 };
    } else {
      PLACE = { x0: COL_X, y0: 100, colStep: -160, rows: 40, rowStep: 140 };
    }
  }
  function cellRect(k) { const col = Math.floor(k / PLACE.rows), row = k % PLACE.rows; const x = PLACE.x0 + col * PLACE.colStep, y0 = PLACE.y0 + row * PLACE.rowStep; return [x, y0, x + 90, y0 + 90]; }
  function locRectAttempt(i, attempt) { return cellRect(i + attempt * 64); }
  function prodRectIn(locR, j) { const x0 = locR[0] + 10 + (j % 4) * 18, y0 = locR[1] + 10 + Math.floor(j / 4) * 18; return [x0, y0, x0 + 12, y0 + 12]; }

  // Find an existing location definition by name (to reuse an orphan from a prior
  // failed attempt instead of failing on the duplicate-name check).
  async function findExistingLoc(tid, name) {
    const list = (await q({ workOrderId: tid, showAutoGenerated: true, $type: "TakeoffLocationDefinitionsQuery" })) || [];
    return list.find((l) => norm(l.name) === norm(name));
  }

  // Ask the background worker to close this takeoff tab. Used when a real
  // duplicate-name collision can only be resolved by the user renaming the line
  // item in the change order — closing the tab drops them back on the CO form,
  // where the failed-commit note tells them what to fix.
  function closeSelfTab() { try { chrome.runtime.sendMessage({ type: "CLOSE_SELF_TAB" }); } catch (e) { try { window.close(); } catch (_) {} } }

  // Find an attached palette product by its user name (product names are unique
  // per takeoff, so a collision is either our own orphan or a real product).
  async function findProductByName(tid, name) {
    const pal = (await q({ takeoffId: tid, $type: "ProductsPaletteAttachedProductsQuery" })) || [];
    let hit = null;
    (function dig(ns) { for (const n of ns || []) { if (n && n.children) dig(n.children); if (!hit && n && n.productId !== undefined && norm(n.name) === norm(name)) hit = n; } })(pal);
    return hit;
  }
  function points(r) { return [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]].map(([x, y]) => ({ x, y, order: 0, $type: "PointDto" })); }
  function shape(rect, layerId, sheetId, isLoc) {
    return {
      id: uuid(), type: isLoc ? 1 : 11, spriteType: isLoc ? 0 : 2, points: points(rect),
      fill: isLoc ? "rgba(163, 73, 164, 1)" : "rgba(0, 0, 0, 1)", stroke: isLoc ? "rgba(163, 73, 164, 1)" : "rgba(0, 0, 0, 1)",
      strokeThickness: isLoc ? 1 : 2, strokeStyle: 0, text: null, fontSize: 12,
      fontColor: isLoc ? "rgba(0, 0, 0, 1)" : "rgba(255, 255, 255, 1)", fontFamily: FONT,
      hasLabel: false, labelText: "", labelType: null, hasBorder: true, sheetId, layerId,
      knownLengthInInches: null, overriddenDistanceInInches: null, textOverrideTemplate: null,
      lineConfig: { lineType: 0, $type: "SolidLineConfigDto" },
      applyLayerOpacityToFill: true, applyLayerOpacityToStroke: true, scale: isLoc ? null : 50, name: null, $type: "ShapeDto",
    };
  }

  // ---- orchestration ---------------------------------------------------------
  let running = false;
  async function orchestrate() {
    const tid = takeoffId();
    if (!tid || running) return;
    const jobs = (await get("coCommitJobs")) || {};
    const job = jobs[tid];
    if (!job || job.status !== "pending") return;
    running = true;
    job.status = "running";
    jobs[tid] = job; await set({ coCommitJobs: jobs });

    status("Preparing to create records…");
    try {
      // Wait for the bridge (headers + open sheet). If no sheet is open the takeoff
      // can't place anything, so after a short grace period we ask the user to open
      // one (rather than hanging). Either way the job ends 'failed', never stuck.
      // The wizard tells us which published sheet to place on (job.sheet, from the
      // sheet-import step). We still need the bridge ready (for headers); we only
      // fall back to the takeoff's currently OPEN sheet when the job carries no
      // sheet (legacy drafts from before the sheet step).
      const jobSheetId = job.sheet && job.sheet.sheetId;
      let st = null;
      for (let i = 0; i < 30; i++) {
        st = await bridgeState();
        if (st && st.ready && (jobSheetId || st.sheetId)) break;
        if (i === 6 && st && st.ready && !jobSheetId && !st.sheetId) status("Open any sheet in this takeoff (Sheets panel) — the wizard needs an open sheet to place the records…", "");
        await sleep(1000);
      }
      if (!st || !st.ready) throw new Error("the takeoff didn't finish loading (couldn't read the session) — reload the takeoff and commit again.");
      const sheetId = jobSheetId || st.sheetId;
      if (!sheetId) throw new Error("no sheet to place on — open the sheet (Sheets panel) or re-run the wizard's sheet step, then commit again.");
      setPlacement(job.sheet);

      const origins = (await q({ $type: "NonBaseBidOriginsListQuery" })) || [];
      const origin = origins.find((o) => norm(o.displayName) === norm(job.coName));
      if (!origin) throw new Error('Could not find the change order "' + job.coName + '" in this takeoff.');

      const layers = (await q({ workOrderId: tid, $type: "TakeoffLayersQuery" })) || [];
      const locLayer = (layers.find((l) => l.type === 2) || {}).layerId;
      const costLayer = (layers.find((l) => l.type === 4 && l.bidOriginId === origin.id) || {}).layerId;
      if (!locLayer || !costLayer) throw new Error("Couldn't resolve the takeoff layers.");

      // Wizard-created location def ids per takeoff — so a retry can delete-and-
      // recreate ITS OWN leftover location (clearing any stacked placements)
      // without ever touching a real location that happens to share the name.
      const tracked = (await get("coWizardCreatedLocs")) || {};
      const trackedList = tracked[tid] || (tracked[tid] = []);
      const saveTracked = async () => { tracked[tid] = trackedList; await set({ coWizardCreatedLocs: tracked }); };
      const trackedP = (await get("coWizardCreatedProds")) || {};
      const trackedProds = trackedP[tid] || (trackedP[tid] = []);
      const saveTrackedProds = async () => { trackedP[tid] = trackedProds; await set({ coWizardCreatedProds: trackedP }); };

      let created = 0;
      for (let li = 0; li < job.locations.length; li++) {
        const loc = job.locations[li];
        if (loc.done) continue;
        // Prepend the change-order name so takeoff line-item names are far less
        // likely to collide with existing locations ("Kitchen" → "CO-3 - Kitchen").
        const typedName = (loc.name || "").trim();
        const coPrefix = (job.coName || "").trim();
        const locName = coPrefix ? coPrefix + " - " + typedName : typedName;
        status('Creating line item "' + locName + '"…');
        if (!loc._defId) {
          const mkDef = (id) => ({ id, takeoffId: tid, projectId: null, number: "", name: locName, building: "", floor: "", zone: "", fill: "rgba(163,73,164,1)", scopeNote: loc.scope || "", scopeNoteLexicalJson: null, internalNotes: "", internalNotesLexicalJson: null, fontSize: 12, fontColor: "rgba(0,0,0,1)", $type: "LocationDefinitionCreateCommand" });
          const newId = uuid();
          let r = await cmd(mkDef(newId));
          if (ok(r)) { loc._defId = newId; trackedList.push(newId); }
          else if (/already exists/i.test(desc(r) || "")) {
            const existing = await findExistingLoc(tid, locName);
            if (existing && trackedList.includes(existing.id)) {
              // Our own orphan from a prior failed attempt — remove it (clears any
              // stacked placements) and recreate cleanly.
              await cmd({ id: existing.id, takeoffId: tid, $type: "LocationDefinitionRemoveCommand" });
              const i = trackedList.indexOf(existing.id); if (i >= 0) trackedList.splice(i, 1);
              const freshId = uuid();
              r = await cmd(mkDef(freshId));
              if (!ok(r)) throw new Error("location definition — " + desc(r));
              loc._defId = freshId; loc._placed = false; trackedList.push(freshId);
            } else {
              // A real location (not one of ours) already owns this name. The user
              // must rename the line item — fail the commit (the CO form shows the
              // note) and close this takeoff tab so they land back on that form.
              const dupErr = new Error('The line item "' + typedName + '" (as "' + locName + '") already exists in this takeoff — rename it in the change order, then commit again.');
              dupErr.closeTab = true;
              throw dupErr;
            }
          } else throw new Error("location definition — " + desc(r));
          await saveTracked();
          jobs[tid] = job; await set({ coCommitJobs: jobs });
        }
        // Placement — if the chosen cell is already occupied, step to the next
        // free cell rather than failing. Keep the rect we actually used so the
        // products nest inside it.
        if (!loc._placed) {
          let lastErr = "";
          for (let attempt = 0; attempt < 16; attempt++) {
            const rect = locRectAttempt(li, attempt);
            const r = await cmd({ id: uuid(), takeoffId: tid, sheetType: 0, locationDefinitionId: loc._defId, aiRecognizedLocation: null, representation: shape(rect, locLayer, sheetId, true), $type: "LocationCreateCommand" });
            if (ok(r)) { loc._rect = rect; loc._placed = true; break; }
            lastErr = desc(r);
            // Only a collision/overlap is retryable; a different error is real.
            if (!/(intersect|overlap|occupi|already|exist|same|coordinat|position|location)/i.test(lastErr || "")) break;
          }
          if (!loc._placed) throw new Error("placing location — " + lastErr);
          jobs[tid] = job; await set({ coCommitJobs: jobs });
        }

        for (let pj = 0; pj < loc.products.length; pj++) {
          const p = loc.products[pj];
          if (p.done) continue;
          status('Adding product "' + p.name + '"…');
          const apId = uuid();
          let r = await cmd({ takeoffId: tid, attachedProductId: apId, $type: "ProductsPaletteAttachCustomProductCommand" });
          if (!ok(r)) throw new Error("creating product — " + desc(r));
          trackedProds.push(apId); await saveTrackedProds();
          const pd = (await q({ takeoffId: tid, attachedProductId: apId, $type: "ProductsPaletteAttachedProductQuery" })) || {};
          const dims = { count: (pd.dimensions && pd.dimensions.count) || 3, x: 1, x_Description: null, xEditable: true, y: 1, y_Description: null, yEditable: true, z: 1, z_Description: null, zEditable: true };
          // type:1 = Product Type "PP" (a required field that real products carry;
          // leaving it 0/unset renders the product but breaks proposal + budget
          // grids). dims x/y/z=1 + taxRegulationsType=5 make it ready to draw.
          const nameCmd = { id: apId, takeoffId: tid, fill: pd.fill || "rgba(0,0,0,1)", strokeThickness: pd.strokeThickness != null ? pd.strokeThickness : 2, userInputProductName: p.name, defaultShapeRepresentation: pd.defaultShapeRepresentation, eachProductWidthCalculationMethod: pd.eachProductWidthCalculationMethod, dimensions: dims, facilityLaborCategoryId: pd.facilityLaborCategoryId, taxRegulationsType: 5, spriteType: pd.spriteType, takeoffMethod: pd.takeoffMethod, type: 1, description: null, $type: "AttachedProductEditCommonPropertiesCommand" };
          r = await cmd(nameCmd);
          if (!ok(r) && /unique/i.test(desc(r) || "")) {
            // A product with this name already exists — if it's our own orphan from a
            // prior failed attempt, remove it and retry; otherwise leave it alone.
            const dup = await findProductByName(tid, p.name);
            if (dup && dup.id !== apId && trackedProds.includes(dup.id)) {
              await cmd({ attachedProductId: dup.id, takeoffId: tid, $type: "ProductsPaletteDetachProductCommand" });
              const di = trackedProds.indexOf(dup.id); if (di >= 0) trackedProds.splice(di, 1); await saveTrackedProds();
              r = await cmd(nameCmd);
            } else {
              throw new Error('A product named "' + p.name + '" already exists in this takeoff — rename it in the wizard and commit again.');
            }
          }
          if (!ok(r)) throw new Error("naming product — " + desc(r));
          r = await cmd({ attachedProductId: apId, takeoffId: tid, desiredUnitDraftingPreSellTaxPrice: money(0), desiredUnitFabricationPreSellTaxPrice: money(p.price), desiredUnitInstallPreSellTaxPrice: money(0), $type: "AttachedProductAddDesiredUnitPreSellTaxPricesCommand" });
          if (!ok(r)) throw new Error("pricing product — " + desc(r));
          const locR = loc._rect || cellRect(li);
          r = await cmd({ id: uuid(), takeoffId: tid, sheetType: 0, attachedProductId: apId, activeBidOriginId: origin.id, representation: shape(prodRectIn(locR, pj), costLayer, sheetId, false), $type: "CostObjectCreateCommand" });
          if (!ok(r)) throw new Error("placing product — " + desc(r));
          p.done = true; created++;
        }
        loc.done = true;
        jobs[tid] = job; await set({ coCommitJobs: jobs }); // checkpoint
      }

      await markCommitted(job);
      delete jobs[tid]; await set({ coCommitJobs: jobs });
      status("Done — created " + created + " product" + (created === 1 ? "" : "s") + " for “" + job.coName + "”. Click “Recalculate direct costs and labor” to update the change-order total.", "ok");
    } catch (e) {
      job.status = "failed"; job.error = String(e && e.message || e);
      jobs[tid] = job; await set({ coCommitJobs: jobs });
      status("Couldn't finish: " + job.error, "err");
      // A duplicate line-item name can only be fixed by renaming on the CO form —
      // the failed-job note already shows there, so close this tab to send the user
      // back to it. (set() above has propagated the error to that tab.)
      if (e && e.closeTab) { running = false; setTimeout(closeSelfTab, 600); return; }
    } finally {
      running = false;
    }
  }

  // Mark the CO's wizard items committed so the CO-page wizard shows them locked.
  async function markCommitted(job) {
    const all = (await get("coWizard")) || {};
    const entry = all[job.coId];
    if (!entry) return;
    for (const loc of entry.locations || []) {
      if ((loc.name || "").trim()) loc.committed = true;
      loc.products = (loc.products || []).filter((p) => (p.name || "").trim());
      for (const p of loc.products) p.committed = true;
    }
    entry.pushed = true; entry.updated = Date.now();
    all[job.coId] = entry; await set({ coWizard: all });
  }

  // ---- status card -----------------------------------------------------------
  function ensureStyle() {
    if (document.getElementById("ic-cowt-style")) return;
    const st = document.createElement("style");
    st.id = "ic-cowt-style";
    st.textContent = `
      #ic-cowt{position:fixed;right:20px;bottom:20px;z-index:2147483600;max-width:360px;background:var(--ic-bg, #fff);color:var(--ic-fg, #1f2937);
        border:1px solid var(--ic-border, #e5e7eb);border-left:4px solid #7c3aed;border-radius:10px;box-shadow:0 10px 34px rgba(0,0,0,.22);
        padding:12px 14px;font:13px/1.4 -apple-system,Segoe UI,Roboto,sans-serif}
      #ic-cowt.ok{border-left-color:#16a34a}
      #ic-cowt.err{border-left-color:#dc2626}
      #ic-cowt .h{font-weight:700;margin-bottom:3px;display:flex;align-items:center;gap:8px}
      #ic-cowt .h b{flex:1}
      #ic-cowt .x{cursor:pointer;border:none;background:var(--ic-bg-2, #f3f4f6);width:22px;height:22px;border-radius:6px;font-size:14px;color:var(--ic-fg, #374151)}
      #ic-cowt .msg{color:var(--ic-fg, #334155)}
      #ic-cowt .spin{width:13px;height:13px;border:2px solid var(--ic-violet-border, #ddd6fe);border-top-color:#7c3aed;border-radius:50%;animation:iccowtSpin .7s linear infinite}
      @keyframes iccowtSpin{to{transform:rotate(360deg)}}`;
    (document.head || document.documentElement).appendChild(st);
  }
  function status(msg, kind) {
    ensureStyle();
    let el = document.getElementById("ic-cowt");
    if (!el) { el = document.createElement("div"); el.id = "ic-cowt"; document.body.appendChild(el); }
    el.className = kind || "";
    const spinner = kind ? "" : '<span class="spin"></span>';
    el.innerHTML = '<div class="h">' + spinner + "<b>Quick Change Order</b><button class='x' title='Dismiss'>×</button></div><div class='msg'></div>";
    el.querySelector(".msg").textContent = msg;
    el.querySelector(".x").addEventListener("click", () => el.remove());
  }

  // ---- kick off --------------------------------------------------------------
  let scheduled = false;
  function schedule() {
    if (scheduled || !takeoffId()) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; orchestrate().catch((e) => IC.warn("co-wizard-takeoff", e)); }, 1200);
  }
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.coCommitJobs) schedule(); });
  IC.registerFeature({ id: "co-wizard-takeoff", mount: schedule });
})();
