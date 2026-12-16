/* InnerCider — Send QC photos (on by default, opt-out in Options)
 *
 * For projects whose Files tab has a "QC Photos" folder, a "Send QC photos"
 * button sits next to the page-turn meeting button: on a work order's detail
 * page (in the Created By / Modified By footer) and along the bottom of a WO
 * grid when exactly one work order is checked. It opens a compose dialog with:
 *
 *   • To filled from the project's Project Team in Innergy (its external
 *     contacts); CC with the project's internal project manager and
 *     coordinator. Every chip can be moved between the two or removed, and
 *     more people can be added from your 365 contacts.
 *   • A subject and body built from the work order: model, quantity, material,
 *     finish and any other "Label: value" lines in its instructions.
 *   • The photos filed under QC Photos for that work order, checked, as
 *     thumbnails. They're attached (shrunk to 2000 px unless you untick that)
 *     and sent through Microsoft Graph by background/features/qc-photos.js, or
 *     saved to your Outlook Drafts.
 *
 * Innergy data: the internal query names for a project's files, its contacts
 * and a work order's details aren't documented, so this tries likely names and
 * also learns the real ones from Innergy's own traffic (qc-photos-main.js
 * forwards it). A learned query is saved and reused for every project, so
 * opening a project's Files or Contacts once is enough if a guess misses.
 */

(() => {
  "use strict";

  const IC = window.InnerCider;
  const ORIGIN = "https://app.innergy.com";
  const DETAIL_RE = /#\/projects\/([0-9a-fA-F-]{20,})\/workOrder\/([0-9a-fA-F-]{20,})\/details/i;
  const PROJ_RE = /projects\/([0-9a-fA-F-]{20,})/i;
  const QC_FOLDER_RE = /\bq\.?\s*c\.?\s*(photos?|pics?|pictures?|images?)\b/i;
  const IMAGE_RE = /\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?)$/i;
  const EMAIL_RE = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
  const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const STORE_KEY = "qcLearnedQueries";
  const CACHE_MS = 60_000, RETRY_MS = 30_000;

  let enabled = true; // on by default
  chrome.storage.local.get("qcPhotosEnabled", (d) => { enabled = d.qcPhotosEnabled !== false; mount(); });
  chrome.storage.onChanged.addListener((c, a) => {
    if (a === "local" && c.qcPhotosEnabled) { enabled = c.qcPhotosEnabled.newValue !== false; mount(); }
  });

  const lower = (v) => String(v || "").toLowerCase();
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  function fullUrl(u) {
    if (!u) return "";
    if (/^https?:/i.test(u)) return u;
    if (u.charAt(0) === "#") return ORIGIN + "/" + u;
    return u.charAt(0) === "/" ? ORIGIN + u : ORIGIN + "/" + u;
  }
  function send(type, extra) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(Object.assign({ type }, extra || {}), (resp) => {
          if (chrome.runtime.lastError) { resolve({ ok: false, error: chrome.runtime.lastError.message }); return; }
          resolve(resp || { ok: false, error: "no response" });
        });
      } catch (e) { resolve({ ok: false, error: String(e) }); }
    });
  }

  // ---- Response shapes -------------------------------------------------------
  function listOf(json) {
    if (Array.isArray(json)) return json;
    if (!json || typeof json !== "object") return [];
    for (const k of ["data", "Data", "items", "Items", "value", "results", "Results", "rows"]) if (Array.isArray(json[k])) return json[k];
    return [];
  }
  const linkText = (v) => (v && typeof v === "object" ? (v.DisplayName || v.Title || v.Name || v.Text || "") : (v || ""));

  function normFile(it) {
    const nm = it.Name != null ? it.Name : it.name;
    let name = linkText(nm);
    if (!name) name = (it.NameWithoutExtension || "") + (it.Extension ? "." + it.Extension : "");
    const url = (nm && typeof nm === "object" && (nm.Url || nm.DownloadUrl)) || it.Url || it.DownloadUrl || it.FileUrl || it.url || "";
    const wo = it.WorkOrderNumber || it.WorkOrderName || it.WorkOrder || null;
    return {
      id: lower(it.Id || it.id),
      parentId: lower(it.ParentId || it.parentId || it.FolderId || ""),
      isFolder: !!(it.IsFolder != null ? it.IsFolder : it.isFolder),
      name: String(name || "").trim(),
      url: url ? fullUrl(url) : "",
      woId: lower(wo && typeof wo === "object" ? (wo.Id || wo.ObjectId || "") : ""),
      path: lower(it.Path || ""),
    };
  }
  const looksLikeFiles = (json) => { const l = listOf(json); return l.length > 0 && l.some((it) => it && typeof it === "object" && ("IsFolder" in it || "isFolder" in it)); };

  // An email anywhere in the first two levels of an object: a key that says
  // "email" first, any email-looking string otherwise.
  function findEmail(o, depth) {
    if (!o || typeof o !== "object" || depth > 2) return "";
    for (const [k, v] of Object.entries(o)) if (/e-?mail/i.test(k) && typeof v === "string" && EMAIL_RE.test(v.trim())) return v.trim();
    for (const v of Object.values(o)) if (typeof v === "string" && EMAIL_RE.test(v.trim())) return v.trim();
    for (const v of Object.values(o)) { const e = v && typeof v === "object" ? findEmail(v, depth + 1) : ""; if (e) return e; }
    return "";
  }
  function normContact(it) {
    const email = findEmail(it, 0);
    if (!email) return null;
    const c = it.Contact && typeof it.Contact === "object" ? it.Contact : it;
    const first = c.FirstName || c.firstName || "", last = c.LastName || c.lastName || "";
    const name = String(linkText(c.FullName || c.fullName || c.DisplayName || c.Name || c.name) || `${first} ${last}`).trim() || email;
    const company = linkText(c.Company || c.CompanyName || it.Company || it.CompanyName || "");
    const role = linkText(it.Role || it.RoleName || it.ProjectRole || it.TeamRole || it.ContactRole || it.ContactType ||
      it.Position || it.Type || c.Role || c.Title || c.JobTitle || c.Position || "");
    return { email, name, first: first || name.split(/\s+/)[0], company: String(company || ""), role: String(role || "") };
  }
  const looksLikeContacts = (json) => { const l = listOf(json); return l.length > 0 && l.some((it) => it && typeof it === "object" && findEmail(it, 0)); };

  function findKey(o, re, depth) {
    if (!o || typeof o !== "object" || depth > 2) return undefined;
    for (const [k, v] of Object.entries(o)) if (re.test(k) && typeof v === "string") return v;
    for (const v of Object.values(o)) { const r = v && typeof v === "object" && !Array.isArray(v) ? findKey(v, re, depth + 1) : undefined; if (r !== undefined) return r; }
    return undefined;
  }
  const looksLikeWo = (json) => !!json && typeof json === "object" && !Array.isArray(json) && findKey(json, /^instructions/i, 0) !== undefined;

  // ---- Query guesses + learning ----------------------------------------------
  // Each kind: guesses to try (ID is replaced by the project / WO id), and a
  // learned template { query, method, idKey } once Innergy's own traffic shows
  // the real one.
  const KINDS = {
    files: {
      scope: "project",
      test: looksLikeFiles,
      guesses: [
        { ProjectId: "ID", $type: "ProjectAttachmentsQuery" },
        { ProjectId: "ID", $type: "ProjectFilesQuery" },
        { ProjectId: "ID", $type: "ProjectFilesGridQuery" },
        { ProjectId: "ID", $type: "ProjectDocumentsQuery" },
      ],
    },
    contacts: {
      scope: "project",
      test: looksLikeContacts,
      // The project's Project Team (the external contacts), not its internal
      // staff, so only "team" queries count.
      guesses: [
        { ProjectId: "ID", $type: "ProjectTeamQuery" },
        { ProjectId: "ID", $type: "ProjectTeamMembersQuery" },
        { ProjectId: "ID", $type: "ProjectTeamContactsQuery" },
        { ProjectId: "ID", $type: "ProjectTeamGridQuery" },
      ],
    },
    // The project's internal people (project manager, coordinator), CC'd.
    staff: {
      scope: "project",
      test: looksLikeContacts,
      guesses: [
        { ProjectId: "ID", $type: "ProjectContactsQuery" },
        { ProjectId: "ID", $type: "ProjectContactsGridQuery" },
        { ProjectId: "ID", $type: "ProjectEmployeesQuery" },
      ],
    },
    wo: {
      scope: "wo",
      test: looksLikeWo,
      guesses: [
        { WorkOrderId: "ID", $type: "ProjectWorkOrderDetailsQuery" },
        { ProjectWorkOrderId: "ID", $type: "ProjectWorkOrderDetailsQuery" },
        { WorkOrderId: "ID", $type: "WorkOrderDetailsQuery" },
        { Id: "ID", $type: "ProjectWorkOrderQuery" },
      ],
    },
  };
  let learned = {};
  const deadGuesses = new Set(); // "$type" of guesses that failed this page load
  chrome.storage.local.get(STORE_KEY, (d) => {
    learned = d[STORE_KEY] || {};
    // An earlier build saved any contacts query as the recipients' source; one
    // that isn't a Project Team query is the internal staff list.
    if (learned.contacts && !/team/i.test(String(learned.contacts.query && learned.contacts.query.$type))) {
      if (!learned.staff) learned.staff = learned.contacts;
      delete learned.contacts;
      chrome.storage.local.set({ [STORE_KEY]: learned });
    }
  });

  function currentIds() {
    const h = location.hash || "";
    const det = h.match(DETAIL_RE);
    const pid = lower((h.match(PROJ_RE) || [])[1]);
    const wid = lower(det ? det[2] : (h.match(/workOrders?\/([0-9a-fA-F-]{20,})/i) || [])[1]);
    return { pid, wid };
  }

  function learn(kind, query, method, idKey) {
    const tpl = { query: Object.assign({}, query), method, idKey };
    // A folder/paging cursor in the captured query would narrow every replay to
    // that folder; ask for the whole tree instead.
    for (const k of Object.keys(tpl.query)) if (k !== idKey && /folder|parent/i.test(k)) tpl.query[k] = null;
    const prev = learned[kind];
    if (prev && prev.query.$type === tpl.query.$type && prev.idKey === idKey && prev.method === method) return;
    learned[kind] = tpl;
    chrome.storage.local.set({ [STORE_KEY]: learned });
    IC.log(`QC photos: learned Innergy's ${kind} query (${tpl.query.$type})`);
    // A project that had no answer before may have one now.
    for (const [pid, st] of projects) if (!st.files) projects.delete(pid);
    mount();
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.source !== "ic-qc-sniff") return;
    const { query, method, data } = e.data;
    if (!query || typeof query !== "object") return;
    const { pid, wid } = currentIds();
    const keyFor = (id) => id && Object.keys(query).find((k) => typeof query[k] === "string" && lower(query[k]) === id);
    const type = String(query.$type || "");
    if (/attach|file|folder|document/i.test(type) && looksLikeFiles(data)) { const k = keyFor(pid); if (k) learn("files", query, method, k); }
    // On the project's Project Team page (#/projects/<id>/projectTeam), any
    // people list for this project is the team, whatever Innergy calls it.
    else if ((/team/i.test(type) || /\/projectTeam\b/i.test(location.hash || "")) && looksLikeContacts(data)) { const k = keyFor(pid); if (k) learn("contacts", query, method, k); }
    else if (/contact|employee|staff/i.test(type) && looksLikeContacts(data)) { const k = keyFor(pid); if (k) learn("staff", query, method, k); }
    else if (/workorder/i.test(type) && looksLikeWo(data)) { const k = keyFor(wid); if (k) learn("wo", query, method, k); }
  });

  function fill(tpl, idKey, id) {
    const q = JSON.parse(JSON.stringify(tpl));
    if (idKey) q[idKey] = id;
    else for (const k of Object.keys(q)) if (q[k] === "ID") q[k] = id;
    return q;
  }

  // Run the learned query for `kind`, else each guess in turn; null when none
  // gives an answer of the right shape.
  async function fetchKind(kind, id) {
    const K = KINDS[kind];
    const L = learned[kind];
    if (L) {
      const r = await IC.innergy.runQuery(fill(L.query, L.idKey, id), { method: L.method === "POST" ? "POST" : "GET" });
      if (r && K.test(r)) return r;
      if (r && kind !== "wo") return r; // a real answer that's just empty (no files / contacts)
    }
    for (const g of K.guesses) {
      if (deadGuesses.has(kind + g.$type + Object.keys(g)[0])) continue;
      const r = await IC.innergy.runQuery(fill(g, null, id));
      if (r && K.test(r)) { learned[kind] = { query: g, method: "GET", idKey: Object.keys(g).find((k) => g[k] === "ID") }; chrome.storage.local.set({ [STORE_KEY]: learned }); return r; }
      deadGuesses.add(kind + g.$type + Object.keys(g)[0]);
    }
    return null;
  }

  // ---- Project state: files, QC folder ------------------------------------
  const projects = new Map(); // pid → { loading, at, files: [..] | null, qcFolders: Set }
  function projectState(pid) {
    if (!pid) return null;
    let st = projects.get(pid);
    const stale = st && !st.loading && Date.now() - st.at > (st.files ? CACHE_MS : RETRY_MS);
    if (!st || stale) {
      st = { loading: true, at: Date.now(), files: st ? st.files : null, qcFolders: st ? st.qcFolders : new Set() };
      projects.set(pid, st);
      fetchKind("files", pid).then((json) => {
        st.loading = false; st.at = Date.now();
        st.files = json ? listOf(json).filter((x) => x && typeof x === "object").map(normFile) : null;
        st.qcFolders = new Set((st.files || []).filter((f) => f.isFolder && QC_FOLDER_RE.test(f.name)).map((f) => f.id));
        mount();
      });
    }
    return st;
  }

  // QC files for a work order: everything below a QC Photos folder, split into
  // the ones filed under this WO (its own folder tree, or a subfolder named for
  // its number) and the rest.
  function qcFilesFor(st, wo) {
    if (!st || !st.files || !st.qcFolders.size) return { mine: [], all: [] };
    const byId = new Map(st.files.map((f) => [f.id, f]));
    const ancestors = (f) => {
      const out = [];
      for (let p = byId.get(f.parentId), n = 0; p && n < 40; p = byId.get(p.parentId), n++) out.push(p);
      if (!out.length && f.path) for (const id of f.path.split("/").filter(Boolean)) if (id !== f.id && byId.has(id)) out.push(byId.get(id));
      return out;
    };
    const woId = lower(wo.id), woNum = lower(wo.number);
    const all = [], mine = [];
    for (const f of st.files) {
      if (f.isFolder) continue;
      const anc = ancestors(f);
      if (!anc.some((a) => st.qcFolders.has(a.id))) continue;
      all.push(f);
      const forWo = (woId && (f.woId === woId || anc.some((a) => a.id === woId))) ||
        (woNum && anc.some((a) => lower(a.name).includes(woNum)));
      if (forWo) mine.push(f);
    }
    return { mine, all };
  }

  // ---- Context: which work order --------------------------------------------
  let selection = null; // from meeting-scheduler-main.js (ic-wo-sel)
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.source !== "ic-wo-sel") return;
    selection = e.data.payload;
    mount();
  });

  function detailWo() {
    const m = (location.hash || "").match(DETAIL_RE);
    if (!m) return null;
    let number = "", name = "";
    // Header "<WO number> - <WO name>"; the number's own hyphens aren't spaced.
    for (const el of document.querySelectorAll("div,span,h1,h2,h3")) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join("").trim();
      const mm = own.match(/^(P-\d+-\d+\S*)\s+-\s+(.+)$/);
      if (mm && own.length < 120) { number = mm[1]; name = mm[2].trim(); break; }
    }
    return { pid: lower(m[1]), id: lower(m[2]), number, name, url: location.href, onDetail: true };
  }
  function gridWo() {
    const s = selection;
    if (!s || s.multi || !s.url) return null;
    const pid = lower(s.projectId || (String(s.url).match(PROJ_RE) || [])[1]);
    const id = lower(s.id || (String(s.url).match(/workOrder\/([0-9a-fA-F-]{20,})/i) || [])[1]);
    if (!pid || !id) return null;
    return { pid, id, number: s.number || "", name: s.name || s.label || "", project: s.project || "", url: fullUrl(s.url) };
  }

  // ---- Buttons ---------------------------------------------------------------
  const CAM_SVG = "<svg viewBox='0 0 24 24'><path d='M9 3 7.2 5H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3H9zm3 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'/></svg>";
  const LOCK_SVG = "<svg viewBox='0 0 24 24'><path d='M12 1a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5zm-3 8V6a3 3 0 0 1 6 0v3H9z'/></svg>";

  function ensureStyle() {
    if (document.getElementById("ic-qc-style")) return;
    const s = document.createElement("style");
    s.id = "ic-qc-style";
    s.textContent = `
.ic-qc-btn{order:2;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;
  background:var(--ic-bg, #fff);color:var(--ic-teal, #0f766e);border:1px solid var(--ic-border, #99d5cc);border-radius:16px;
  font:600 12px/1 -apple-system,Segoe UI,Roboto,sans-serif;padding:5px 12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
#ic-qc-fab.ic-qc-btn{font-size:12.5px;padding:6px 13px;box-shadow:0 2px 8px rgba(0,0,0,.14)}
.ic-qc-btn:hover{background:#0f766e;color:#fff;border-color:#0f766e}
.ic-qc-btn svg{width:14px;height:14px;fill:currentColor}
#ic-qc-overlay{position:fixed;inset:0;z-index:2147483601;background:rgba(15,23,42,.5);display:flex;align-items:center;justify-content:center;
  font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif}
#ic-qc-card{width:720px;max-width:95vw;max-height:92vh;background:var(--ic-bg, #fff);color:var(--ic-fg, #1f2937);border-radius:14px;
  box-shadow:0 24px 70px rgba(0,0,0,.4);display:flex;flex-direction:column;overflow:hidden}
#ic-qc-card .mh{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--ic-border, #e5e7eb)}
#ic-qc-card .mh h2{margin:0;font-size:16px;flex:1}
#ic-qc-card .mx{cursor:pointer;border:none;background:var(--ic-bg-2, #f3f4f6);width:30px;height:30px;border-radius:8px;font-size:17px;color:var(--ic-fg, #374151)}
#ic-qc-card .mb{padding:12px 18px 16px;overflow:auto}
#ic-qc-card label.fl{display:flex;align-items:baseline;gap:8px;font-size:12px;font-weight:700;color:var(--ic-fg-2, #475569);margin:12px 0 4px;text-transform:uppercase;letter-spacing:.03em}
#ic-qc-card label.fl span{font-weight:400;text-transform:none;letter-spacing:0;color:var(--ic-fg-3, #94a3b8)}
#ic-qc-card input[type=text],#ic-qc-card textarea{width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--ic-border, #cbd5e1);border-radius:7px;
  font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;background:var(--ic-bg, #fff);color:var(--ic-fg, #1f2937)}
#ic-qc-card .ctx{font-size:12.5px;color:var(--ic-fg-2, #475569);background:var(--ic-bg-2, #f8fafc);border:1px solid var(--ic-border, #eef1f5);border-radius:7px;padding:8px 10px}
#ic-qc-card .ctx a{color:var(--ic-link, #1a56db)}
.ic-qc-chips{display:flex;flex-wrap:wrap;gap:6px;border:1px solid var(--ic-border, #cbd5e1);border-radius:7px;padding:5px;min-height:36px;position:relative}
.ic-qc-chip{display:inline-flex;align-items:center;gap:5px;background:var(--ic-accent-soft, #eef2fd);border:1px solid var(--ic-accent-border, #c7d0f8);border-radius:12px;
  padding:2px 6px 2px 9px;font-size:12px;color:var(--ic-accent-strong, #1a3a8a)}
.ic-qc-chip b{font-weight:600}
.ic-qc-chip .mv,.ic-qc-chip .x{cursor:pointer;font-weight:700;color:var(--ic-accent-strong, #5566aa);padding:0 2px}
.ic-qc-chips input{border:none!important;outline:none;background:transparent!important;flex:1;min-width:150px;padding:4px!important;width:auto!important}
.ic-qc-ac{position:absolute;left:0;right:0;top:100%;background:var(--ic-bg, #fff);border:1px solid var(--ic-border, #cbd5e1);border-radius:0 0 8px 8px;
  box-shadow:0 10px 24px rgba(0,0,0,.14);max-height:220px;overflow:auto;z-index:5;display:none}
.ic-qc-ac.show{display:block}
.ic-qc-ac div{padding:7px 10px;cursor:pointer;font-size:12.5px}
.ic-qc-ac div:hover,.ic-qc-ac div.on{background:var(--ic-accent-soft, #eef2ff)}
.ic-qc-ac .em{color:var(--ic-fg-2, #64748b);font-size:11.5px}
.ic-qc-sugg{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;font-size:12px;color:var(--ic-fg-2, #475569);align-items:center}
.ic-qc-sugg button{cursor:pointer;border:1px dashed var(--ic-border, #cbd5e1);background:var(--ic-bg, #fff);color:var(--ic-fg, #334155);border-radius:12px;padding:2px 8px;font-size:12px}
.ic-qc-note{font-size:12px;color:var(--ic-warn, #b45309);margin-top:6px}
.ic-qc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:8px;margin-top:4px}
.ic-qc-ph{position:relative;border:2px solid var(--ic-border, #e2e8f0);border-radius:8px;overflow:hidden;cursor:pointer;background:var(--ic-bg-2, #f8fafc)}
.ic-qc-ph.on{border-color:#0f766e}
.ic-qc-ph img{display:block;width:100%;height:92px;object-fit:cover}
.ic-qc-ph .nf{height:92px;display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--ic-fg-3, #94a3b8);padding:4px;text-align:center}
.ic-qc-ph .cap{font-size:11px;padding:3px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ic-fg-2, #475569)}
.ic-qc-ph input{position:absolute;top:6px;left:6px;width:16px;height:16px;margin:0}
.ic-qc-tools{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:8px;font-size:12px;color:var(--ic-fg-2, #475569)}
.ic-qc-tools a{color:var(--ic-link, #1a56db);cursor:pointer}
#ic-qc-card .mf{display:flex;align-items:center;gap:10px;padding:12px 18px;border-top:1px solid var(--ic-border, #e5e7eb)}
#ic-qc-card .mf .msg{flex:1;font-size:12.5px}
#ic-qc-card .mf button{cursor:pointer;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:600;border:1px solid var(--ic-border, #cbd5e1);background:var(--ic-bg, #fff);color:var(--ic-fg, #334155)}
#ic-qc-card .mf button.go{background:#0f766e;border-color:#0f766e;color:#fff}
#ic-qc-card .mf button:disabled{opacity:.6;cursor:default}
.ic-qc-auth{display:flex;flex-direction:column;align-items:center;text-align:center;gap:12px;padding:34px 20px 30px}
.ic-qc-auth .ic-ai{width:48px;height:48px;border-radius:50%;background:var(--ic-teal-soft, #e6f6f3);display:flex;align-items:center;justify-content:center;color:var(--ic-teal, #0f766e)}
.ic-qc-auth .ic-ai svg{width:24px;height:24px;fill:currentColor}
.ic-qc-auth button{min-width:260px;background:#0f766e;color:#fff;border:none;border-radius:11px;cursor:pointer;padding:14px 26px;font:700 15px/1 -apple-system,Segoe UI,Roboto,sans-serif}
.ic-qc-auth button:disabled{opacity:.65;cursor:default}
.ic-qc-auth .err{font-size:12.5px;color:var(--ic-danger, #b91c1c);max-width:440px}
.ic-qc-auth .sub{font-size:12px;color:var(--ic-fg-3, #94a3b8);max-width:440px}
.ic-qc-done{text-align:center;padding:16px 10px}
.ic-qc-done a{display:inline-block;margin-top:10px;padding:8px 14px;border-radius:8px;background:#0f766e;color:#fff;text-decoration:none;font-weight:600}
.ic-qc-done ul{text-align:left;display:inline-block;margin:8px 0 0;color:var(--ic-danger, #b91c1c);font-size:12px}
`;
    (document.head || document.documentElement).appendChild(s);
  }

  function labelFor(n) { return n ? `Send QC photos · ${n}` : "Send QC photos"; }

  function placeButton(id, dock, wo, count) {
    let b = document.getElementById(id);
    const label = labelFor(count);
    if (!b) {
      ensureStyle();
      b = document.createElement("button");
      b.id = id;
      b.type = "button";
      b.className = "ic-qc-btn";
      b.title = "Email this work order's QC photos to the project contacts";
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); openModal(b._icWo); });
      dock.appendChild(b);
    } else if (b.parentElement !== dock) {
      dock.appendChild(b);
    }
    b._icWo = wo;
    if (b.dataset.icLabel !== label) { b.dataset.icLabel = label; b.innerHTML = CAM_SVG + "<span>" + label + "</span>"; }
  }
  function removeButton(id) { const b = document.getElementById(id); if (b) { b.remove(); IC.ui.pruneDocks(); } }

  function applyDetail() {
    const wo = enabled ? detailWo() : null;
    const st = wo && projectState(wo.pid);
    if (!wo || !st || !st.qcFolders.size) { removeButton("ic-qc-detail-btn"); return; }
    const row = IC.ui.detailFooterRow();
    if (!row) return;
    placeButton("ic-qc-detail-btn", IC.ui.detailDock(row), wo, qcFilesFor(st, wo).mine.length);
  }
  function applyFab() {
    const wo = enabled ? gridWo() : null;
    const st = wo && projectState(wo.pid);
    if (!wo || !st || !st.qcFolders.size) { removeButton("ic-qc-fab"); return; }
    placeButton("ic-qc-fab", IC.ui.fabDock(), wo, qcFilesFor(st, wo).mine.length);
  }
  function mount() { try { applyDetail(); applyFab(); } catch (e) { IC.warn("QC photos mount failed", e); } }

  // ---- Email content ---------------------------------------------------------
  async function fetchProjectName(pid) {
    const arr = await IC.innergy.runQuery({ $type: "ProjectsPickerQuery" });
    if (!Array.isArray(arr)) return "";
    const p = arr.find((x) => x && lower(x.id || x.Id || x.value) === pid);
    return p ? String(p.name || p.Name || p.text || "").trim() : "";
  }
  const cleanProject = (s) => String(s || "").replace(/^P-\d+-\d+\s*-\s*/i, "").trim();

  // The work order's instructions as plain text: from Innergy's WO query, or
  // from the Instructions block on the detail page when that query is unknown.
  async function woInstructions(wo) {
    const json = await fetchKind("wo", wo.id).catch(() => null);
    if (json) {
      const raw = findKey(json, /^instructions(html)?$/i, 0) || "";
      const text = /<[a-z][^>]*>/i.test(raw) ? IC.htmlToText(raw) : String(raw).trim();
      const qty = json.ProductsQuantitySum || json.productsQuantitySum;
      if (text) return { text, qty };
    }
    if (wo.onDetail) {
      for (const el of document.querySelectorAll("label,span,div,h3,h4,dt,th")) {
        if (el.children.length || !/^\s*(special\s+)?instructions:?\s*$/i.test(el.textContent || "")) continue;
        const holder = el.nextElementSibling || (el.parentElement && el.parentElement.nextElementSibling);
        const t = holder && holder.innerText ? holder.innerText.trim() : "";
        if (t) return { text: t, qty: null };
      }
    }
    return { text: "", qty: null };
  }

  // "Label: value" lines become details; the first other line is the model.
  function productDetails(wo, ins) {
    const fields = [], free = [];
    let text = String(ins.text || "");
    // Flattened to one line (no line breaks survived): break before each
    // "Label:" so the details still come apart.
    if (!/\n/.test(text.trim())) text = text.replace(/\s+(?=[A-Z][A-Za-z]{2,20}\s*:)/g, "\n");
    for (const line of text.split(/\n/).map((l) => l.trim()).filter(Boolean)) {
      const m = line.match(/^([A-Za-z][A-Za-z0-9 /&#.()'-]{0,32}?)\s*:\s*(.+)$/);
      if (m && !/^https?$/i.test(m[1])) fields.push([m[1].trim(), m[2].trim()]);
      else free.push(line);
    }
    const has = (re) => fields.some(([k]) => re.test(k));
    const out = [];
    out.push(["Work order", wo.number || wo.name || ""]);
    const model = free.length ? free.shift() : wo.name;
    if (model && !has(/^(model|item|product)$/i)) out.push(["Model", model]);
    if (!has(/^(qty|quantity)$/i) && ins.qty) out.push(["Quantity", String(ins.qty)]);
    for (const f of fields) out.push(f);
    return { lines: out, notes: free };
  }

  function buildBody(wo, project, details, toNames) {
    const greet = toNames.length === 1 ? `Hi ${toNames[0]},` : "Hi all,";
    const what = `${wo.name || "this order"}${project ? ` for ${project}` : ""}`;
    const lines = details.lines.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
    const notes = details.notes.length ? "\n\nNotes:\n" + details.notes.join("\n") : "";
    return `${greet}\n\nAttached are the QC photos of ${what}. Please review them and let us know if they're approved or if you have any comments.\n\n` +
      lines.join("\n") + notes + "\n\nThank you,\n";
  }

  // ---- Modal -----------------------------------------------------------------
  let M = null;
  function closeModal() { const o = document.getElementById("ic-qc-overlay"); if (o) o.remove(); document.removeEventListener("keydown", onKey, true); M = null; }
  function onKey(e) { if (e.key === "Escape" && M && !M.busy) closeModal(); }
  function setMsg(t, err) { if (M) { M.el.msg.textContent = t || ""; M.el.msg.style.color = err ? "var(--ic-danger, #b91c1c)" : "var(--ic-fg-2, #475569)"; } }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "QC_PROGRESS" && M && M.busy) setMsg(msg.text, false);
  });

  async function openModal(wo) {
    if (!wo) return;
    ensureStyle();
    closeModal();
    const overlay = document.createElement("div");
    overlay.id = "ic-qc-overlay";
    overlay.addEventListener("click", (e) => { if (e.target === overlay && !(M && M.busy)) closeModal(); });
    overlay.innerHTML = `
<div id="ic-qc-card">
  <div class="mh"><h2>Send QC photos</h2><button class="mx" title="Close">×</button></div>
  <div class="mb">
    <div class="ic-qc-auth">
      <div class="ic-ai">${LOCK_SVG}</div>
      <div class="am">Checking your Microsoft connection…</div>
      <button type="button" style="display:none">Connect &amp; verify access</button>
      <div class="err"></div><div class="sub"></div>
    </div>
    <div class="ic-qc-form" style="display:none">
      <div class="ctx"></div>
      <label class="fl">To</label>
      <div class="ic-qc-chips to"><input type="text" placeholder="Type a name or email…" /><div class="ic-qc-ac"></div></div>
      <label class="fl">CC</label>
      <div class="ic-qc-chips cc"><input type="text" placeholder="Type a name or email…" /><div class="ic-qc-ac"></div></div>
      <div class="ic-qc-sugg"></div>
      <div class="ic-qc-note contacts-note" style="display:none"></div>
      <label class="fl">Subject</label>
      <input type="text" class="subj" />
      <label class="fl">Message <span>your saved email signature is added below it</span></label>
      <textarea class="body" rows="11"></textarea>
      <label class="fl">Photos <span class="pcount"></span></label>
      <div class="ic-qc-note photos-note" style="display:none"></div>
      <div class="ic-qc-grid"></div>
      <div class="ic-qc-tools">
        <a class="all">Select all</a><a class="none">Select none</a>
        <label><input type="checkbox" class="resize" checked /> Shrink photos to 2000 px (smaller email)</label>
      </div>
    </div>
  </div>
  <div class="mf"><span class="msg"></span><button class="cancel">Cancel</button><button class="draft" disabled>Save to Outlook drafts</button><button class="go" disabled>Send</button></div>
</div>`;
    document.body.appendChild(overlay);
    document.addEventListener("keydown", onKey, true);
    const q = (c) => overlay.querySelector(c);
    M = {
      wo, to: [], cc: [], contacts: [], photos: [], user: null, ready: false, busy: false, bodyEdited: false,
      el: {
        card: q("#ic-qc-card"), auth: q(".ic-qc-auth"), authMsg: q(".ic-qc-auth .am"), authBtn: q(".ic-qc-auth button"),
        authErr: q(".ic-qc-auth .err"), authSub: q(".ic-qc-auth .sub"), form: q(".ic-qc-form"), ctx: q(".ctx"),
        toBox: q(".ic-qc-chips.to"), ccBox: q(".ic-qc-chips.cc"), sugg: q(".ic-qc-sugg"), contactsNote: q(".contacts-note"),
        subj: q(".subj"), body: q(".body"), grid: q(".ic-qc-grid"), pcount: q(".pcount"), photosNote: q(".photos-note"),
        resize: q(".resize"), msg: q(".mf .msg"), go: q(".mf .go"), draft: q(".mf .draft"),
      },
    };
    const E = M.el;
    q(".mx").addEventListener("click", () => { if (!M.busy) closeModal(); });
    q(".cancel").addEventListener("click", () => { if (!M.busy) closeModal(); });
    q(".all").addEventListener("click", () => setAllPhotos(true));
    q(".none").addEventListener("click", () => setAllPhotos(false));
    E.go.addEventListener("click", () => submit("send"));
    E.draft.addEventListener("click", () => submit("draft"));
    E.authBtn.addEventListener("click", connect);
    E.body.addEventListener("input", () => { M.bodyEdited = true; });
    wireChips(E.toBox, "to");
    wireChips(E.ccBox, "cc");

    // Context line (filled in as the project name arrives).
    const a = document.createElement("a");
    a.href = wo.url; a.target = "_blank"; a.rel = "noopener";
    a.textContent = `${wo.name || "Work order"}${wo.number ? ` (${wo.number})` : ""}`;
    E.ctx.append("Work order: ", a);

    renderPhotos();
    setAuth("checking");
    // Innergy data loads while the Microsoft check runs.
    M.loading = loadInnergy(wo);
    const r = await send("QC_STATUS");
    if (!M || M.wo !== wo) return;
    if (r && r.ok && r.authenticated) onAuthenticated(r.user);
    else setAuth("needauth", r || {});
  }

  function setAuth(state, detail) {
    if (!M) return;
    const E = M.el, ready = state === "ready";
    E.form.style.display = ready ? "" : "none";
    E.auth.style.display = ready ? "none" : "";
    E.go.disabled = E.draft.disabled = !ready;
    E.authBtn.style.display = state === "needauth" || state === "connecting" ? "" : "none";
    E.authBtn.disabled = state !== "needauth";
    E.authBtn.textContent = state === "connecting" ? "Connecting…" : "Connect & verify access";
    E.authErr.textContent = state === "needauth" && detail && detail.error && !detail.needsClientId ? detail.error : "";
    E.authSub.textContent = state === "needauth"
      ? (detail && detail.needsClientId ? "Set your Azure Client ID in the extension's Options first." :
        "Sending QC photos needs permission to create drafts and send mail (Mail.ReadWrite, Mail.Send) and to look up your 365 contacts.")
      : "";
    E.authMsg.textContent = state === "checking" ? "Checking your Microsoft connection…" :
      state === "connecting" ? "Opening Microsoft sign-in…" : "Connect your Microsoft account to send QC photos.";
  }

  async function connect() {
    if (!M) return;
    setAuth("connecting");
    const r = await send("QC_VERIFY");
    if (!M) return;
    if (!r || !r.ok) { setAuth("needauth", { error: (r && r.error) || "Sign-in failed. Please try again." }); return; }
    onAuthenticated(r.user);
  }

  async function onAuthenticated(user) {
    if (!M || M.ready) return;
    M.ready = true;
    M.user = user || null;
    setAuth("ready");
    setMsg("Loading the project's contacts and photos…");
    await M.loading;
    if (!M) return;
    setMsg("");
    applyContacts();
  }

  // Project name, contacts, WO details and the photo list.
  async function loadInnergy(wo) {
    const [projName, contactsJson, staffJson, ins] = await Promise.all([
      wo.project ? Promise.resolve(wo.project) : fetchProjectName(wo.pid),
      fetchKind("contacts", wo.pid).catch(() => null),
      fetchKind("staff", wo.pid).catch(() => null),
      woInstructions(wo),
    ]);
    if (!M || M.wo !== wo) return;
    const project = cleanProject(projName);
    M.project = project;
    M.details = productDetails(wo, ins);
    if (project) M.el.ctx.append(` · ${project}`);
    M.el.subj.value = `QC Photos: ${project ? project + " - " : ""}${wo.name || ""}${wo.number ? ` (${wo.number})` : ""}`.trim();
    M.contactsLoaded = !!contactsJson;
    const seen = new Set();
    M.contacts = listOf(contactsJson).concat(listOf(staffJson))
      .map((it) => (it && typeof it === "object" ? normContact(it) : null))
      .filter((c) => c && !seen.has(lower(c.email)) && seen.add(lower(c.email)));
    // Photos: refresh the project's files so a just-uploaded photo shows up.
    projects.delete(wo.pid);
    const st = projectState(wo.pid);
    while (st.loading) await new Promise((r) => setTimeout(r, 150));
    if (!M || M.wo !== wo) return;
    const { mine, all } = qcFilesFor(st, wo);
    M.photosAreOthers = !mine.length && all.length > 0;
    M.photos = (mine.length ? mine : all).map((f) => ({ ...f, on: !M.photosAreOthers && IMAGE_RE.test(f.name) && !!f.url }));
    renderPhotos();
  }

  // The Project Team's external contacts go in To. Internal people (your own
  // email domain) who are the project manager or coordinator go in CC; when
  // Innergy gives no roles, every internal person on the project is CC'd. Other
  // internal people are offered below the fields.
  const LEAD_RE = /manager|coordinator|\bp\.?m\b|\bp\.?c\b/i;
  function applyContacts() {
    const E = M.el;
    const myEmail = lower(M.user && M.user.email);
    const myDomain = myEmail.split("@")[1] || "";
    const isInternal = (c) => myDomain && lower(c.email).split("@")[1] === myDomain;
    const internal = M.contacts.filter(isInternal);
    const anyRoles = internal.some((c) => c.role);
    for (const c of M.contacts) {
      if (!isInternal(c)) addChip("to", c.email, c.name);
      else if (lower(c.email) !== myEmail && (!anyRoles || LEAD_RE.test(c.role))) addChip("cc", c.email, c.name);
    }
    if (!M.contactsLoaded) {
      E.contactsNote.style.display = "";
      E.contactsNote.textContent = "Couldn't load this project's Project Team from Innergy. Add recipients by hand, or open the project's Project Team tab once so InnerCider can learn where Innergy keeps it, then reopen this.";
    } else if (!M.contacts.some((c) => !isInternal(c))) {
      E.contactsNote.style.display = "";
      E.contactsNote.textContent = "This project's Project Team has no external contacts with an email address in Innergy. Add recipients by hand.";
    }
    refreshBody();
    renderSuggestions();
  }

  function refreshBody() {
    if (!M || M.bodyEdited || !M.details) return;
    const names = M.to.map((r) => { const c = M.contacts.find((x) => lower(x.email) === r.key); return c ? c.first : ""; }).filter(Boolean);
    M.el.body.value = buildBody(M.wo, M.project, M.details, names.length === M.to.length ? names : []);
  }

  // ---- Recipient chips -------------------------------------------------------
  function box(field) { return field === "to" ? M.el.toBox : M.el.ccBox; }
  function addChip(field, email, name) {
    email = String(email || "").trim();
    if (!email) return;
    const key = lower(email);
    if (M.to.some((r) => r.key === key) || M.cc.some((r) => r.key === key)) return;
    M[field].push({ key, email, name: name || email });
    renderChips();
  }
  function removeChip(key) {
    M.to = M.to.filter((r) => r.key !== key);
    M.cc = M.cc.filter((r) => r.key !== key);
    renderChips();
  }
  function moveChip(key) {
    const inTo = M.to.find((r) => r.key === key);
    if (inTo) { M.to = M.to.filter((r) => r.key !== key); M.cc.push(inTo); }
    else { const r = M.cc.find((x) => x.key === key); if (r) { M.cc = M.cc.filter((x) => x.key !== key); M.to.push(r); } }
    renderChips();
  }
  function renderChips() {
    for (const field of ["to", "cc"]) {
      const b = box(field);
      b.querySelectorAll(".ic-qc-chip").forEach((c) => c.remove());
      const input = b.querySelector("input");
      for (const r of M[field]) {
        const chip = document.createElement("span");
        chip.className = "ic-qc-chip";
        const n = document.createElement("b"); n.textContent = r.name; n.title = r.email;
        const mv = document.createElement("span"); mv.className = "mv"; mv.textContent = field === "to" ? "→CC" : "→To";
        mv.title = field === "to" ? "Move to CC" : "Move to To";
        mv.addEventListener("click", () => moveChip(r.key));
        const x = document.createElement("span"); x.className = "x"; x.textContent = "×"; x.title = "Remove";
        x.addEventListener("click", () => removeChip(r.key));
        chip.append(n, mv, x);
        b.insertBefore(chip, input);
      }
    }
    renderSuggestions();
    refreshBody();
  }
  // Project contacts that aren't on the email (removed, or skipped as yourself).
  function renderSuggestions() {
    const s = M.el.sugg;
    s.innerHTML = "";
    const left = M.contacts.filter((c) => !M.to.some((r) => r.key === lower(c.email)) && !M.cc.some((r) => r.key === lower(c.email)));
    if (!left.length) return;
    s.append("Also on this project:");
    for (const c of left) {
      for (const field of ["to", "cc"]) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = `+ ${c.name} (${field === "to" ? "To" : "CC"})`;
        b.title = c.email + (c.role ? " · " + c.role : "");
        b.addEventListener("click", () => addChip(field, c.email, c.name));
        s.appendChild(b);
      }
    }
  }

  function wireChips(b, field) {
    const input = b.querySelector("input"), ac = b.querySelector(".ic-qc-ac");
    let items = [], idx = -1, t = null;
    const hide = () => { ac.classList.remove("show"); idx = -1; };
    b.addEventListener("click", (e) => { if (e.target === b) input.focus(); });
    const commitTyped = () => {
      for (const part of input.value.split(/[,;\s]+/)) if (EMAIL_RE.test(part)) addChip(field, part, part);
      input.value = "";
    };
    input.addEventListener("input", () => {
      clearTimeout(t);
      const v = input.value.trim();
      if (v.length < 2) { hide(); return; }
      t = setTimeout(async () => {
        const local = M.contacts.filter((c) => lower(c.name + " " + c.email).includes(lower(v)));
        const r = await send("QC_PEOPLE_SEARCH", { q: v });
        if (!M) return;
        const seen = new Set();
        items = local.concat((r && r.ok && r.people) || [])
          .filter((p) => !seen.has(lower(p.email)) && seen.add(lower(p.email)))
          .filter((p) => !M.to.some((x) => x.key === lower(p.email)) && !M.cc.some((x) => x.key === lower(p.email)));
        ac.innerHTML = "";
        idx = -1;
        if (!items.length) { hide(); return; }
        for (const p of items) {
          const d = document.createElement("div");
          d.innerHTML = `<div>${esc(p.name)}</div><div class="em">${esc(p.email)}</div>`;
          d.addEventListener("click", () => { addChip(field, p.email, p.name); input.value = ""; hide(); input.focus(); });
          ac.appendChild(d);
        }
        ac.classList.add("show");
      }, 250);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === "," || e.key === ";") {
        e.preventDefault();
        if (idx >= 0 && items[idx]) { addChip(field, items[idx].email, items[idx].name); input.value = ""; }
        else commitTyped();
        hide();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!items.length) return;
        idx = (idx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        [...ac.children].forEach((c, i) => c.classList.toggle("on", i === idx));
      } else if (e.key === "Escape") { e.stopPropagation(); hide(); }
      else if (e.key === "Backspace" && !input.value && M[field].length) removeChip(M[field][M[field].length - 1].key);
    });
    input.addEventListener("blur", () => setTimeout(() => { if (M) { if (EMAIL_RE.test(input.value.trim())) commitTyped(); hide(); } }, 200));
  }

  // ---- Photos ----------------------------------------------------------------
  function renderPhotos() {
    if (!M) return;
    const E = M.el;
    E.grid.innerHTML = "";
    const n = M.photos.filter((p) => p.on).length;
    E.pcount.textContent = M.photos.length ? `${n} of ${M.photos.length} selected` : "";
    E.photosNote.style.display = "none";
    E.photosNote.style.color = "";
    if (!M.photos.length) {
      E.photosNote.style.display = "";
      E.photosNote.textContent = M.details ? "No files in this project's QC Photos folder yet." : "Loading photos…";
      if (!M.details) E.photosNote.style.color = "var(--ic-fg-3, #94a3b8)";
      return;
    }
    if (M.photosAreOthers) {
      E.photosNote.style.display = "";
      E.photosNote.textContent = "None of the QC photos are filed under this work order, so all of the project's QC photos are shown. Tick the ones to send.";
    }
    if (M.photos.some((p) => !p.url)) {
      E.photosNote.style.display = "";
      E.photosNote.textContent = "Innergy didn't give a download link for some files, so they can't be attached.";
    }
    for (const p of M.photos) {
      const d = document.createElement("div");
      d.className = "ic-qc-ph" + (p.on ? " on" : "");
      d.title = p.name;
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = p.on; cb.disabled = !p.url;
      const pic = IMAGE_RE.test(p.name) && p.url && !/\.(heic|heif|tiff?)$/i.test(p.name);
      const media = document.createElement(pic ? "img" : "div");
      if (pic) { media.src = p.url; media.loading = "lazy"; media.alt = p.name; media.referrerPolicy = "no-referrer"; }
      else { media.className = "nf"; media.textContent = p.name.split(".").pop().toUpperCase() + " file"; }
      const cap = document.createElement("div"); cap.className = "cap"; cap.textContent = p.name;
      d.append(media, cap, cb);
      const toggle = () => { if (!p.url) return; p.on = !p.on; renderPhotos(); };
      d.addEventListener("click", (e) => { if (e.target !== cb) toggle(); });
      cb.addEventListener("change", toggle);
      E.grid.appendChild(d);
    }
  }
  function setAllPhotos(on) { if (!M) return; for (const p of M.photos) if (p.url) p.on = on; renderPhotos(); }

  // ---- Send ------------------------------------------------------------------
  async function submit(mode) {
    if (!M || M.busy) return;
    const E = M.el;
    const photos = M.photos.filter((p) => p.on && p.url).map((p) => ({ url: p.url, name: p.name }));
    if (mode === "send" && !M.to.length) { setMsg("Add at least one To recipient.", true); return; }
    if (mode === "send" && !photos.length && !confirm("No photos are selected. Send the email without photos?")) return;
    M.busy = true;
    E.go.disabled = E.draft.disabled = true;
    setMsg(mode === "send" ? "Sending…" : "Saving the draft…");
    const r = await send("QC_SEND", {
      email: {
        mode,
        to: M.to.map((x) => ({ email: x.email, name: x.name })),
        cc: M.cc.map((x) => ({ email: x.email, name: x.name })),
        subject: E.subj.value.trim() || "QC Photos",
        body: E.body.value,
        photos,
        resize: E.resize.checked,
      },
    });
    if (!M) return;
    M.busy = false;
    if (!r || !r.ok) {
      E.go.disabled = E.draft.disabled = false;
      setMsg(((mode === "send" ? "Couldn't send: " : "Couldn't save the draft: ") + ((r && r.error) || "unknown error")), true);
      return;
    }
    showDone(r.result || {}, photos.length);
  }

  function showDone(res, nPhotos) {
    const body = M.el.card.querySelector(".mb");
    const failed = res.failed || [];
    const ok = nPhotos - failed.length;
    let head, sub;
    if (res.sent) {
      head = "QC photos sent";
      sub = `Sent to ${M.to.length + M.cc.length} recipient${M.to.length + M.cc.length === 1 ? "" : "s"} with ${ok} photo${ok === 1 ? "" : "s"}. It's in your Sent Items.`;
    } else if (res.heldBack) {
      head = "Not sent: some photos didn't attach";
      sub = "The email is saved in your Outlook Drafts with the photos that did attach. Check it there and send it yourself.";
    } else {
      head = "Saved to your Outlook drafts";
      sub = `With ${ok} photo${ok === 1 ? "" : "s"} attached. Open it to review and send.`;
    }
    body.innerHTML = `<div class="ic-qc-done"><div style="font-size:38px">${res.sent ? "✅" : "📝"}</div>
      <div style="font-size:15px;font-weight:700;margin-top:4px">${esc(head)}</div>
      <div style="color:var(--ic-fg-2, #475569);margin-top:4px">${esc(sub)}</div></div>`;
    const wrap = body.querySelector(".ic-qc-done");
    if (failed.length) {
      const ul = document.createElement("ul");
      for (const f of failed) { const li = document.createElement("li"); li.textContent = f; ul.appendChild(li); }
      wrap.append(Object.assign(document.createElement("div"), { textContent: "Couldn't attach:", style: "margin-top:10px;font-weight:600" }), ul);
    }
    if (res.webLink) {
      const a = document.createElement("a");
      a.href = res.webLink; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Open in Outlook";
      wrap.appendChild(Object.assign(document.createElement("div"), {})).appendChild(a);
    }
    M.el.card.querySelector(".mf").innerHTML = '<span class="msg" style="flex:1"></span><button class="cancel">Done</button>';
    M.el.card.querySelector(".mf .cancel").addEventListener("click", closeModal);
  }

  window.addEventListener("hashchange", mount);
  IC.registerFeature({ id: "qc-photos", mount });
})();
