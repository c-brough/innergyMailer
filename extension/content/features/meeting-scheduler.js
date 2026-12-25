/* InnerCider — Page-turn meeting scheduler (opt-out, on by default)
 *
 * On a Work-Order grid, when the PM checks exactly ONE work order, a floating
 * "Schedule page-turn meeting" button appears. It opens a modal to create a
 * Teams/Outlook meeting via Microsoft Graph (background graph-meetings.js), using
 * the same Microsoft sign-in as the mail features:
 *
 *   • Recipients autocomplete from 365 contacts (People.Read); default attendees
 *     from Options pre-fill every meeting.
 *   • A scheduling-assistant strip shows attendees' + the room's free/busy for the
 *     chosen day (getSchedule); click a cell to set the start time.
 *   • Room picker lists Teams Rooms (Place.Read.All) and books the chosen one.
 *   • The work order's URL is dropped into the invite body.
 *
 * The single-selection + WO URL come from the MAIN-world reader
 * (meeting-scheduler-main.js) over window.postMessage (ic-wo-sel).
 *
 * Generic meetings: a purple Teams button sits right of the company name in
 * Innergy's header. It opens the same modal with no Innergy context (no page
 * turn, no work order): the user types the subject and body, and the body gets
 * a "Powered by your InnerCider <version>" tagline appended on create.
 *
 * The scheduling window itself (and the Teams button's look) is NOT in this
 * file: it's shared/meetings/scheduler.js, the one copy CPW Utility's home page
 * uses too. This file is the Innergy side only: where the buttons go, what a
 * page turn's subject, context and body are, and the `host` that answers the
 * window through the background worker.
 */

(() => {
  "use strict";

  const IC = window.InnerCider;
  const S = window.InnerCiderMeetings; // shared/meetings/scheduler.js, loaded before this file
  const ORIGIN = "https://app.innergy.com";
  const COMPANY_RE = /^\s*Cider Press Woodworks,? LLC\s*$/i; // header company name
  const DETAIL_RE = /#\/projects\/[0-9a-fA-F-]{20,}\/workOrder\/([0-9a-fA-F-]{20,})\/details/i;

  let enabled = false; // opt-in: off until turned on in Options
  chrome.storage.local.get("meetingSchedulerEnabled", (d) => { enabled = d.meetingSchedulerEnabled === true; apply(); });
  chrome.storage.onChanged.addListener((c, a) => {
    if (a === "local" && c.meetingSchedulerEnabled) { enabled = c.meetingSchedulerEnabled.newValue === true; apply(); }
  });

  // ---- selection from the MAIN-world reader ----------------------------------
  let selection = null; // {url,label,id} | {multi} | null
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.source !== "ic-wo-sel") return;
    selection = e.data.payload;
    apply();
  });

  function fullUrl(u) {
    if (!u) return "";
    if (/^https?:/i.test(u)) return u;
    if (u.charAt(0) === "#") return ORIGIN + "/" + u;
    return u.charAt(0) === "/" ? ORIGIN + u : ORIGIN + "/" + u;
  }

  // ---- subject --------------------------------------------------------------
  // "Page-turn: Project Name - Work Order Name (Work Order Number)", dropping any
  // part we don't have.
  function cleanProject(s) { return String(s || "").replace(/^P-\d+-\d+\s*-\s*/i, "").trim(); }
  // Distinct, cleaned project names across a selection (in first-seen order).
  function distinctProjects(items) {
    const seen = [];
    for (const it of items || []) { const p = cleanProject(it && it.project); if (p && !seen.includes(p)) seen.push(p); }
    return seen;
  }
  function buildSubjectMulti(items, projectName) {
    // Prefer an explicit shared project; otherwise join the distinct projects the
    // selected WOs belong to (a cross-project page turn).
    const proj = cleanProject(projectName) || distinctProjects(items).join(", ");
    if (items.length === 1) {
      const s = items[0];
      const wo = s.name && s.number && s.name !== s.number ? `${s.name} (${s.number})` : (s.name || s.number || s.label || "Work Order");
      return "Page-turn: " + (proj ? proj + " - " : "") + wo;
    }
    const names = items.map((i) => i.name || i.number || i.label).filter(Boolean).join(", ");
    return "Page-turn: " + (proj ? proj + " - " : "") + names;
  }
  function projIdFromHash() { const m = (location.hash || "").match(/projects\/([0-9a-fA-F-]{20,})/); return m ? m[1] : ""; }
  async function fetchProjectName(projId) {
    if (!projId) return "";
    try {
      const r = await fetch(ORIGIN + "/query/run?query=" + encodeURIComponent(JSON.stringify({ $type: "ProjectsPickerQuery" })), { credentials: "include" });
      if (!r.ok) return "";
      const arr = await r.json();
      if (!Array.isArray(arr)) return "";
      const p = arr.find((x) => x && (x.id === projId || x.Id === projId || x.value === projId));
      return p ? String(p.name || p.Name || p.text || "").trim() : "";
    } catch (e) { return ""; }
  }

  // ---- background bridge ------------------------------------------------------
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

  // ---- styles ----------------------------------------------------------------
  function ensureStyle() {
    if (document.getElementById("ic-meet-style")) return;
    const s = document.createElement("style");
    s.id = "ic-meet-style";
    s.textContent = `
#ic-meet-fab{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483600;display:inline-flex;align-items:center;gap:6px;
  background:var(--ic-bg, #fff);color:var(--ic-link, #1a56db);border:1px solid var(--ic-accent-border, #c7d0f8);border-radius:16px;cursor:pointer;padding:6px 13px;white-space:nowrap;
  font:600 12.5px/1 -apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.14)}
#ic-meet-fab:hover{background:#1a56db;color:#fff;border-color:#1a56db}
#ic-meet-fab svg{width:15px;height:15px;fill:currentColor}
.ic-meet-detail-btn{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2;
  display:inline-flex;align-items:center;gap:6px;background:var(--ic-bg, #fff);color:var(--ic-link, #1a56db);border:1px solid var(--ic-accent-border, #c7d0f8);
  border-radius:16px;cursor:pointer;padding:5px 12px;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.08);
  font:600 12px/1 -apple-system,Segoe UI,Roboto,sans-serif}
.ic-meet-detail-btn:hover{background:#1a56db;color:#fff;border-color:#1a56db}
.ic-meet-detail-btn svg{width:14px;height:14px;fill:currentColor}
/* Attention pulse — blue gradient glow ring, five times, on first appearance. */
@keyframes icMeetPulse{
  0%{border-color:#1a56db;box-shadow:0 0 0 0 rgba(37,99,235,.6),0 0 0 0 rgba(96,165,250,.45)}
  60%{border-color:#c7d0f8;box-shadow:0 0 0 5px rgba(37,99,235,0),0 0 0 10px rgba(96,165,250,0)}
  100%{border-color:#c7d0f8;box-shadow:0 0 0 0 rgba(37,99,235,0),0 0 0 0 rgba(96,165,250,0)}
}
.ic-meet-pulse{animation:icMeetPulse .85s ease-out 5}
@media (prefers-reduced-motion:reduce){.ic-meet-pulse{animation:none}}
`;
    (document.head || document.documentElement).appendChild(s);
  }

  const CAL_SVG = S.CAL_SVG;

  // ---- triggers --------------------------------------------------------------
  function apply() { applyFab(); applyDetailBtn(); applyTeamsBtn(); }

  // Purple "Teams" button right of the company name in Innergy's header, for a
  // generic meeting unrelated to any Innergy record. The name is found by its
  // text (Innergy has no stable id for it); the scan is throttled because mount
  // runs on every DOM mutation.
  let teamsScanAt = 0, teamsRetry = null;
  function findCompanyName() {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => COMPANY_RE.test(n.nodeValue || "") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    });
    let n;
    while ((n = w.nextNode())) {
      const el = n.parentElement;
      if (!el || el.closest("#ic-meet-overlay, #ic-notif-panel, script, style, title")) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.height && r.top < 120) return el; // header, not page content
    }
    return null;
  }
  function applyTeamsBtn() {
    const cur = document.getElementById("ic-teams-btn");
    if (!enabled) { if (cur) cur.remove(); return; }
    if (cur && cur.isConnected) return;
    const now = Date.now();
    if (now - teamsScanAt < 1000) {
      if (!teamsRetry) teamsRetry = setTimeout(() => { teamsRetry = null; applyTeamsBtn(); }, 1100);
      return;
    }
    teamsScanAt = now;
    const name = findCompanyName();
    if (!name) return;
    const b = S.createTeamsButton(() => openModal({ generic: true }));
    name.insertAdjacentElement("afterend", b);
  }

  // Floating button on a WO grid when one or more WOs are checked, centered
  // across the screen width to match the detail page's centered button.
  function fab() { return document.getElementById("ic-meet-fab"); }
  // Count of valid selected WOs (1 single, N for a multi-selection — the WOs may
  // span projects), or 0 when nothing qualifies (none selected).
  function selCount() {
    const s = selection;
    if (!enabled || !s) return 0;
    if (s.items && s.items.length) return s.items.length;
    if (s.url) return 1;
    return 0;
  }
  function applyFab() {
    const n = selCount();
    if (!n) { const f = fab(); if (f) f.remove(); return; }
    ensureStyle();
    let b = fab();
    if (!b) {
      b = document.createElement("button");
      b.id = "ic-meet-fab";
      b.classList.add("ic-meet-pulse");
      b.addEventListener("click", () => openModal());
      document.body.appendChild(b);
    }
    const label = n > 1 ? `Schedule page turn · ${n} WOs` : "Schedule page turn";
    if (b.dataset.icLabel !== label) { b.dataset.icLabel = label; b.innerHTML = CAL_SVG + "<span>" + label + "</span>"; }
  }

  // Discrete button on the WO detail page, centered between Created By / Modified By.
  function commonAncestor(a, b) {
    const anc = []; let p = a;
    while (p) { anc.push(p); p = p.parentElement; }
    p = b; while (p) { if (anc.includes(p)) return p; p = p.parentElement; }
    return null;
  }
  function applyDetailBtn() {
    const on = enabled && DETAIL_RE.test(location.hash || "");
    if (!on) { const e = document.getElementById("ic-meet-detail-btn"); if (e) e.remove(); return; }
    if (document.getElementById("ic-meet-detail-btn")) return; // already placed
    const spans = [...document.querySelectorAll("span.bold")].filter((s) => /created by:|modified by:/i.test(s.textContent || ""));
    if (spans.length < 2) return; // footer not rendered yet
    const row = commonAncestor(spans[0], spans[1]);
    if (!row) return;
    ensureStyle();
    if (getComputedStyle(row).position === "static") row.style.position = "relative";
    const b = document.createElement("button");
    b.id = "ic-meet-detail-btn";
    b.className = "ic-meet-detail-btn ic-meet-pulse";
    b.title = "Schedule a page-turn meeting for this work order";
    b.innerHTML = CAL_SVG + "<span>Schedule page turn</span>";
    b.addEventListener("click", openModalFromDetail);
    row.appendChild(b);
  }

  // Build the meeting context from the WO detail page and open the modal.
  async function openModalFromDetail() {
    const woId = ((location.hash || "").match(DETAIL_RE) || [])[1] || null;
    let number = "", name = "";
    // Header is "<WO number> - <WO name>", e.g. "P-26-1050-003p - desk". The WO
    // number's own hyphens aren't spaced, so split only on a spaced " - ".
    for (const el of document.querySelectorAll("div,span,h1,h2,h3")) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join("").trim();
      const mm = own.match(/^(P-\d+-\d+\S*)\s+-\s+(.+)$/);
      if (mm && own.length < 70) { number = mm[1]; name = mm[2].trim(); break; }
    }
    const project = await fetchProjectName(projIdFromHash());
    openModal({ url: location.href, label: name || number || "Work Order", id: woId, number, name, project });
  }

  // ---- the window's host ----------------------------------------------------
  // What shared/meetings/scheduler.js asks of its surroundings, answered through
  // the background worker (background/features/graph-meetings.js).
  const stored = (key) => new Promise((r) => chrome.storage.local.get(key, (d) => r(d[key])));
  const host = {
    status: async () => {
      const r = await send("MEETING_STATUS");
      if (r && r.needsClientId) r.hint = "Tip: set your Azure Client ID in the extension's Options first.";
      return r;
    },
    connect: () => send("MEETING_VERIFY"),
    peopleSearch: (q) => send("MEETING_PEOPLE_SEARCH", { q }),
    getSchedule: (a) => send("MEETING_GET_SCHEDULE", a),
    listRooms: () => send("MEETING_LIST_ROOMS"),
    createMeeting: (meeting) => send("MEETING_CREATE", { meeting }),
    defaultAttendees: async () => (await stored("meetingDefaultAttendees")) || [],
    autoRecord: async () => (await stored("meetingAutoRecord")) !== false,
    roomsUnavailable: "(rooms unavailable — see Options)",
  };

  // ---- open the window --------------------------------------------------------
  function openModal(ctxArg) {
    const generic = !!(ctxArg && ctxArg.generic);
    if (generic) {
      // No Innergy context: the user types the subject and body, and the body
      // gets a tagline on create.
      S.open({
        title: "Schedule Teams meeting",
        subjectPlaceholder: "Meeting subject", requireSubject: true,
        bodyRows: 6, bodyPlaceholder: "What's the meeting about?",
        tagline: "Powered by your InnerCider " + chrome.runtime.getManifest().version,
      }, host);
      return;
    }
    const sel = ctxArg && (ctxArg.url || ctxArg.items) ? ctxArg : selection;
    if (!sel || (!sel.url && !(sel.items && sel.items.length))) return;
    const items = sel.items && sel.items.length ? sel.items : [sel];
    const multi = items.length > 1;
    // Shared project label only; a cross-project multi has none, and the subject
    // and context fall back to each WO's own project.
    const project = sel.project || "";
    const woUrl = fullUrl(items[0].url);

    // Context: one WO link, or a project-grouped list for multiple.
    const ctx = document.createElement("div");
    const woLink = (it) => {
      const a = document.createElement("a");
      a.href = fullUrl(it.url); a.target = "_blank"; a.rel = "noopener";
      a.textContent = (it.name || it.label) + (it.number ? " (" + it.number + ")" : "");
      a.style.cssText = "display:block;color:var(--ic-link, #1a56db);word-break:break-all";
      return a;
    };
    if (multi) {
      const projs = distinctProjects(items);
      const head = projs.length > 1
        ? items.length + " work orders · " + projs.length + " projects"
        : items.length + " work orders · " + (cleanProject(project) || projs[0] || "same project");
      ctx.appendChild(Object.assign(document.createElement("div"),
        { textContent: head, style: "font-weight:600;margin-bottom:4px" }));
      if (projs.length > 1) {
        // Cross-project: group the WOs under each project heading.
        for (const pn of projs) {
          ctx.appendChild(Object.assign(document.createElement("div"),
            { textContent: pn, style: "font-weight:600;color:var(--ic-fg-2, #475569);margin:6px 0 2px" }));
          for (const it of items.filter((i) => cleanProject(i.project) === pn)) ctx.appendChild(woLink(it));
        }
      } else {
        for (const it of items) ctx.appendChild(woLink(it));
      }
    } else {
      ctx.appendChild(Object.assign(document.createElement("span"), { textContent: "Work order: " }));
      const a = document.createElement("a");
      a.href = woUrl; a.target = "_blank"; a.rel = "noopener"; a.textContent = items[0].label || woUrl;
      a.style.color = "var(--ic-link, #1a56db)";
      ctx.appendChild(a);
    }

    const crossProject = distinctProjects(items).length > 1;
    const body = multi
      ? "Page-turn review for the following work orders:\n\n" + items.map((it) => {
          const proj = crossProject ? cleanProject(it.project) : "";
          const wo = `${it.name || it.label}${it.number ? " (" + it.number + ")" : ""}`;
          return `• ${proj ? proj + " — " : ""}${wo}: ${fullUrl(it.url)}`;
        }).join("\n") + "\n"
      : `Page-turn review for work order ${items[0].label || ""}.\n\nWork order: ${woUrl}\n`;

    const win = S.open({
      title: "Schedule page-turn meeting",
      context: ctx,
      subject: buildSubjectMulti(items, project),
      fallbackSubject: "Page Turn",
      body,
    }, host);
    // Project name isn't a column on the project-scoped grid — fill it from the
    // picker, unless the user has already tweaked the subject.
    if (!project && !multi) {
      fetchProjectName(projIdFromHash()).then((pn) => {
        if (pn) win.setSubjectIfUntouched(buildSubjectMulti(items, pn));
      });
    }
  }

  // mount: nothing heavy — selection is pushed from the MAIN reader. Re-assert the
  // button after SPA re-renders.
  IC.registerFeature({ id: "meeting-scheduler", mount: apply });
})();
