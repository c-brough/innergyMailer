/* InnerCider — shared Teams meeting scheduler: the window
 *
 * ONE COPY, TWO HOMES. This file and graph.js beside it are used by:
 *   • this extension, on app.innergy.com (content/features/meeting-scheduler.js
 *     opens it; background/features/graph-meetings.js runs graph.js), and
 *   • CPW Utility (https://cpw-utility.vercel.app), whose home page has the same
 *     Teams button. It copies this folder at a pinned commit
 *     (scripts/sync-meeting-scheduler.mjs there) and never edits the copy.
 * Change the scheduler HERE, then run that sync in CPW Utility.
 *
 * So this file must stay free of anything only one of them has: no chrome.*,
 * no Innergy DOM or URLs, no imports. Everything it needs from its surroundings
 * comes through the `host` handed to open():
 *
 *   host.status()              → { ok, authenticated, user?, hint?, error? }   silent check
 *   host.connect()             → { ok, result?: { user, rooms: { ok } }, error? }   interactive sign-in
 *   host.peopleSearch(q)       → { ok, people: [{ name, email }] }
 *   host.getSchedule({ emails, start, end, interval }) → { ok, schedules: [{ email, availabilityView }] }
 *   host.listRooms()           → { ok, rooms: [{ name, email, capacity, floor }] }
 *   host.createMeeting(m)      → { ok, meeting: { joinUrl, webLink, autoRecord?, autoRecordError? }, error? }
 *   host.defaultAttendees()    → [email, …]                       (optional)
 *   host.autoRecord()          → boolean                          (optional, default true)
 *   host.setAutoRecord(on)     → shows a "Record automatically" box in the form when present (optional)
 *   host.roomsUnavailable      → text for the room list when it can't be read (optional)
 *   host.dark()                → true to draw the window dark when the page defines no --ic-* colors (optional)
 *
 * It is a plain script, not a module: content scripts can't import, and a
 * bundler can still load it for its side effect. It defines one global,
 * `InnerCiderMeetings`.
 */

(function (root) {
  "use strict";

  const DAY_START = 7, DAY_END = 19, SLOT_MIN = 30; // scheduling-assistant window
  // Higher-contrast but harmonious: green / amber / coral / violet / steel.
  const AV_COLOR = { "0": "#5fb98e", "1": "#f2b441", "2": "#e07a6b", "3": "#9b84cf", "4": "#8098b3" };
  const AV_LABEL = { "0": "Free", "1": "Tentative", "2": "Busy", "3": "Out of office", "4": "Working elsewhere" };

  const CAL_SVG = "<svg viewBox='0 0 24 24'><path d='M7 2v2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2H7zm12 6v11H5V8h14z'/></svg>";
  const CAM_SVG = "<svg viewBox='0 0 24 24'><path d='M4 6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2.4l4.4 3.1A1 1 0 0 0 22 16V8a1 1 0 0 0-1.6-.8L16 10.4V8a2 2 0 0 0-2-2H4z'/></svg>";
  const LOCK_SVG = "<svg viewBox='0 0 24 24'><path d='M12 1a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5zm-3 8V6a3 3 0 0 1 6 0v3H9zm3 4a2 2 0 0 1 1 3.73V20h-2v-3.27A2 2 0 0 1 12 13z'/></svg>";

  // Every color is `var(--ic-<token>, <light color>)`. In the extension the
  // tokens come from content/core.js while Innergy is dark; a host with no such
  // tokens asks for `.ic-dark` (host.dark), which defines the same values here.
  const STYLE = `
#ic-teams-btn{display:inline-flex;align-items:center;gap:5px;margin-left:10px;vertical-align:middle;flex:none;
  background:#5b5fc7;color:#fff;border:1px solid #5b5fc7;border-radius:14px;cursor:pointer;padding:4px 11px;white-space:nowrap;
  font:600 12px/1 -apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,.15)}
#ic-teams-btn:hover{background:#4b4fb0;border-color:#4b4fb0}
#ic-teams-btn svg{width:14px;height:14px;fill:currentColor}
#ic-meet-overlay.ic-dark{--ic-bg:#1f2329;--ic-bg-2:#2a2f37;--ic-accent-soft:#1e2a44;--ic-border:#3d444f;--ic-accent-border:#34477a;
  --ic-fg:#e6e8eb;--ic-fg-2:#b3bac5;--ic-fg-3:#8b94a1;--ic-link:#7aa7ff;--ic-accent-strong:#b9c8ff;
  --ic-danger:#f87171;--ic-ok:#4ade80;--ic-warn:#fbbf24;color-scheme:dark}
#ic-meet-overlay{position:fixed;inset:0;z-index:2147483601;background:rgba(15,23,42,.5);display:flex;align-items:center;
  justify-content:center;font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;animation:icMeetFade .18s ease-out}
@keyframes icMeetFade{from{opacity:0}to{opacity:1}}
#ic-meet-card{width:680px;max-width:94vw;max-height:90vh;background:var(--ic-bg, #fff);color:var(--ic-fg, #1f2937);border-radius:14px;
  box-shadow:0 24px 70px rgba(0,0,0,.4);display:flex;flex-direction:column;overflow:hidden;text-align:left}
#ic-meet-card .mh{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--ic-border, #e5e7eb)}
#ic-meet-card .mh h2{margin:0;font-size:16px;flex:1;color:inherit;font-family:inherit;font-weight:700;letter-spacing:0;text-transform:none}
#ic-meet-card .mx{cursor:pointer;border:none;background:var(--ic-bg-2, #f3f4f6);width:30px;height:30px;border-radius:8px;font-size:17px;color:var(--ic-fg, #374151)}
#ic-meet-card .mb{padding:14px 18px;overflow:auto}
#ic-meet-card label.fl{display:block;font-size:12px;font-weight:700;color:var(--ic-fg-2, #475569);margin:12px 0 4px;text-transform:uppercase;letter-spacing:.03em}
#ic-meet-card input[type=text],#ic-meet-card input[type=date],#ic-meet-card input[type=time],#ic-meet-card select,#ic-meet-card textarea{
  width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--ic-border, #cbd5e1);border-radius:7px;font:13px inherit;
  background:var(--ic-bg, #fff);color:var(--ic-fg, #1f2937)}
#ic-meet-card .row{display:flex;gap:10px;flex-wrap:wrap}
#ic-meet-card .row>div{flex:1;min-width:120px}
#ic-meet-card label.rec{display:flex;align-items:center;gap:7px;margin-top:12px;font-size:12.5px;color:var(--ic-fg-2, #475569);cursor:pointer}
.ic-chips{display:flex;flex-wrap:wrap;gap:6px;border:1px solid var(--ic-border, #cbd5e1);border-radius:7px;padding:5px;min-height:38px;position:relative}
.ic-chip{display:inline-flex;align-items:center;gap:5px;background:var(--ic-accent-soft, #eef2fd);border:1px solid var(--ic-accent-border, #c7d0f8);border-radius:12px;padding:2px 6px 2px 9px;font-size:12px;color:var(--ic-accent-strong, #1a3a8a)}
.ic-chip b{font-weight:600}
.ic-chip .x{cursor:pointer;font-weight:700;color:var(--ic-accent-strong, #5566aa)}
#ic-meet-card .ic-chips input[type=text]{border:none;outline:none;background:transparent;color:inherit;flex:1;min-width:140px;width:auto;font:13px inherit;padding:4px}
.ic-ac{position:absolute;left:0;right:0;top:100%;background:var(--ic-bg, #fff);border:1px solid var(--ic-border, #cbd5e1);border-top:none;border-radius:0 0 8px 8px;
  box-shadow:0 10px 24px rgba(0,0,0,.14);max-height:220px;overflow:auto;z-index:5;display:none}
.ic-ac.show{display:block}
.ic-ac div{padding:7px 10px;cursor:pointer;font-size:12.5px}
.ic-ac div:hover,.ic-ac div.on{background:var(--ic-accent-soft, #eef2ff)}
.ic-ac .nm{font-weight:600}
.ic-ac .em{color:var(--ic-fg-2, #64748b);font-size:11.5px}
.ic-sa{margin-top:6px;border:1px solid var(--ic-border, #cbd3dd);border-radius:8px;overflow:auto}
.ic-sa table{border-collapse:collapse;width:100%;font-size:11px}
.ic-sa td,.ic-sa th{border:1px solid var(--ic-border, #d5dbe3);padding:0;height:22px}
.ic-sa th{position:sticky;top:0;background:var(--ic-bg-2, #eef2f7);font-weight:700;color:var(--ic-fg, #334155);padding:3px 4px;white-space:nowrap;text-align:left}
.ic-sa .who{position:sticky;left:0;background:var(--ic-bg, #fff);padding:3px 8px;white-space:nowrap;font-weight:700;color:var(--ic-fg, #1f2937);max-width:160px;overflow:hidden;text-overflow:ellipsis}
.ic-sa .cell{width:18px;cursor:pointer}
.ic-sa .cell.sel{box-shadow:inset 0 0 0 2px #1a3a8a}
.ic-sa-legend{display:flex;gap:12px;flex-wrap:wrap;margin:7px 2px 0;font-size:11px;color:var(--ic-fg-2, #475569)}
.ic-sa-legend span{display:inline-flex;align-items:center;gap:5px;font-weight:600}
.ic-sa-legend i{width:12px;height:12px;border-radius:3px;display:inline-block;border:1px solid rgba(0,0,0,.18)}
#ic-meet-card .mf{display:flex;align-items:center;gap:10px;padding:12px 18px;border-top:1px solid var(--ic-border, #e5e7eb)}
#ic-meet-card .mf .msg{flex:1;font-size:12.5px}
#ic-meet-card .mf button{cursor:pointer;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:600;border:1px solid var(--ic-border, #cbd5e1);background:var(--ic-bg, #fff);color:var(--ic-fg, #334155)}
#ic-meet-card .mf button.go{background:#1a56db;border-color:#1a56db;color:#fff}
#ic-meet-card .mf button.go:disabled{opacity:.6;cursor:default}
#ic-meet-card .ctx{font-size:12.5px;color:var(--ic-fg-2, #475569);background:var(--ic-bg-2, #f8fafc);border:1px solid var(--ic-border, #eef1f5);border-radius:7px;padding:8px 10px}
#ic-meet-card .ctx a{color:var(--ic-link, #1a56db);word-break:break-all}
.ic-done{text-align:center;padding:10px}
.ic-done .j{display:inline-block;margin:8px 6px 0;padding:8px 14px;border-radius:8px;background:#1a56db;color:#fff;text-decoration:none;font-weight:600}
.ic-done .j.alt{background:var(--ic-bg, #fff);color:var(--ic-link, #1a56db);border:1px solid #1a56db}
.ic-auth{display:flex;flex-direction:column;align-items:center;text-align:center;gap:12px;padding:34px 20px 30px}
.ic-auth-icon{width:48px;height:48px;border-radius:50%;background:var(--ic-accent-soft, #eef2fd);display:flex;align-items:center;justify-content:center;color:var(--ic-link, #1a56db)}
.ic-auth-icon svg{width:24px;height:24px;fill:currentColor}
.ic-auth-msg{font-size:14px;color:var(--ic-fg, #334155);max-width:420px;line-height:1.5}
.ic-auth-btn{display:inline-flex;align-items:center;justify-content:center;gap:9px;min-width:260px;
  background:#1a56db;color:#fff;border:none;border-radius:11px;cursor:pointer;padding:14px 26px;
  font:700 15px/1 -apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 3px 10px rgba(26,86,219,.3)}
.ic-auth-btn:hover{background:#174bc0}
.ic-auth-btn:disabled{opacity:.65;cursor:default;box-shadow:none}
.ic-auth-spin{width:16px;height:16px;border:2.5px solid rgba(255,255,255,.45);border-top-color:#fff;border-radius:50%;
  display:none;animation:icMeetSpin .7s linear infinite}
.ic-auth.busy .ic-auth-spin{display:inline-block}
@keyframes icMeetSpin{to{transform:rotate(360deg)}}
.ic-auth-err{font-size:12.5px;color:var(--ic-danger, #b91c1c);max-width:420px}
.ic-auth-sub{font-size:12px;color:var(--ic-fg-3, #94a3b8)}
`;

  function ensureStyle() {
    if (document.getElementById("ic-meet-shared-style")) return;
    const s = document.createElement("style");
    s.id = "ic-meet-shared-style";
    s.textContent = STYLE;
    (document.head || document.documentElement).appendChild(s);
  }

  // ---- pure helpers (also used by the tests in CPW Utility) -------------------
  function pad(n) { return String(n).padStart(2, "0"); }
  function esc(s) { return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function localDate(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function todayStr() { return localDate(new Date()); }
  function nextHalfHour(now) { const d = now ? new Date(now) : new Date(); d.setMinutes(d.getMinutes() > 30 ? 60 : 30, 0, 0); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function tzName() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } }
  function slotCount() { return Math.round((DAY_END - DAY_START) * 60 / SLOT_MIN); }
  function slotLabel(i) { const mins = DAY_START * 60 + i * SLOT_MIN; const h = Math.floor(mins / 60), m = mins % 60; const ap = h < 12 ? "a" : "p"; const hh = ((h + 11) % 12) + 1; return m === 0 ? `${hh}${ap}` : ""; }
  function slotTime(i) { const mins = DAY_START * 60 + i * SLOT_MIN; return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`; }
  function slotRange(time, durationMin) {
    const [h, m] = (time || "09:00").split(":").map(Number);
    const startIdx = Math.round(((h * 60 + m) - DAY_START * 60) / SLOT_MIN);
    const len = Math.max(1, Math.round(Number(durationMin) / SLOT_MIN));
    return { startIdx, len };
  }
  // Local wall-clock start and end ("YYYY-MM-DDTHH:MM:00"), as Graph wants them
  // beside a time zone name.
  function meetingTimes(date, time, durationMin) {
    const startISO = `${date}T${time}:00`;
    const endD = new Date(new Date(startISO).getTime() + Number(durationMin) * 60000);
    return { startISO, endISO: `${localDate(endD)}T${pad(endD.getHours())}:${pad(endD.getMinutes())}:00` };
  }
  function toHtmlBody(text) {
    const escd = esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, "<br>");
    return `<div>${escd}</div>`;
  }
  // A tagline goes after a few blank lines, or alone when the body is empty.
  function withTagline(body, tagline) {
    if (!tagline) return body;
    return (String(body || "").trim() ? String(body).replace(/\s+$/, "") + "\n\n\n\n" : "") + tagline;
  }
  function isEmail(v) { return /^[^@\s]+@[^@\s]+$/.test(v); }

  // A host method may throw or be missing: always come back with { ok }.
  async function ask(host, name, arg) {
    try {
      if (!host || typeof host[name] !== "function") return { ok: false, error: "not available" };
      return (await host[name](arg)) || { ok: false, error: "no response" };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }

  // ---- the purple Teams button -------------------------------------------------
  function createTeamsButton(onClick) {
    ensureStyle();
    const b = document.createElement("button");
    b.id = "ic-teams-btn";
    b.type = "button";
    b.title = "Schedule a Teams meeting";
    b.innerHTML = CAM_SVG + "<span>Teams</span>";
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onClick(e); });
    return b;
  }

  // ---- modal -------------------------------------------------------------------
  let M = null; // modal state

  function close() {
    const o = document.getElementById("ic-meet-overlay");
    if (o) o.remove();
    if (M && M.onDocClick) document.removeEventListener("click", M.onDocClick, true);
    M = null;
  }
  function isOpen() { return !!M; }

  /* opts:
   *   title            heading of the window
   *   context          a DOM node shown above the subject (what the meeting is about), or null
   *   subject          starting subject ("" for none)
   *   subjectPlaceholder, requireSubject, fallbackSubject (used when the subject is left empty and not required)
   *   body             starting invite body
   *   bodyRows, bodyPlaceholder
   *   tagline          a line added to the end of the invite body on create, or null
   * Returns { close, setSubjectIfUntouched(text) }.
   */
  function open(opts, host) {
    opts = opts || {};
    ensureStyle();
    close();
    const overlay = document.createElement("div");
    overlay.id = "ic-meet-overlay";
    if (host && typeof host.dark === "function" && host.dark()) overlay.classList.add("ic-dark");
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    overlay.innerHTML = `
<div id="ic-meet-card">
  <div class="mh"><h2></h2><button class="mx" title="Close">×</button></div>
  <div class="mb">
    <div class="ic-auth">
      <div class="ic-auth-icon">${LOCK_SVG}</div>
      <div class="ic-auth-msg">Checking your Microsoft connection…</div>
      <button class="ic-auth-btn" type="button"><span class="ic-auth-spin"></span><span class="ic-auth-label">Connect &amp; verify access</span></button>
      <div class="ic-auth-err"></div>
      <div class="ic-auth-sub"></div>
    </div>
    <div class="ic-form" style="display:none">
    <div class="ctx"></div>
    <label class="fl">Subject</label>
    <input type="text" class="subj" />
    <div class="row">
      <div><label class="fl">Date</label><input type="date" class="date" /></div>
      <div><label class="fl">Start</label><input type="time" class="time" /></div>
      <div><label class="fl">Duration</label><select class="dur">
        <option value="15">15 min</option><option value="30" selected>30 min</option>
        <option value="60">1 hour</option><option value="90">1.5 hours</option>
        <option value="120">2 hours</option></select></div>
    </div>
    <label class="fl">Attendees</label>
    <div class="ic-chips att"><input type="text" placeholder="Type a name or email…" /><div class="ic-ac"></div></div>
    <label class="fl">Room</label>
    <select class="room"><option value="">(loading rooms…)</option></select>
    <label class="fl">Availability <span style="font-weight:400;text-transform:none;color:var(--ic-fg-3, #94a3b8)">— click a slot to set the start time</span></label>
    <div class="ic-sa"></div>
    <div class="ic-sa-legend"></div>
    <label class="fl">Invite body</label>
    <textarea class="body" rows="4"></textarea>
    <label class="rec" style="display:none"><input type="checkbox" class="recbox" /> Record and transcribe automatically</label>
    </div>
  </div>
  <div class="mf"><span class="msg"></span><button class="cancel">Cancel</button><button class="go" disabled>Create meeting</button></div>
</div>`;
    document.body.appendChild(overlay);

    const q = (c) => overlay.querySelector(c);
    M = {
      overlay, host, opts,
      att: [], rooms: [], acItems: [], acIndex: -1, subjEdited: false,
      el: {
        card: q("#ic-meet-card"), subj: q(".subj"), date: q(".date"), time: q(".time"), dur: q(".dur"),
        chips: q(".ic-chips.att"), attInput: q(".ic-chips.att input"), ac: q(".ic-ac"),
        room: q(".room"), sa: q(".ic-sa"), legend: q(".ic-sa-legend"), body: q(".body"),
        rec: q("label.rec"), recBox: q(".recbox"),
        msg: q(".mf .msg"), go: q(".mf .go"), ctx: q(".ctx"),
        form: q(".ic-form"), auth: q(".ic-auth"), authMsg: q(".ic-auth-msg"),
        authBtn: q(".ic-auth-btn"), authLabel: q(".ic-auth-label"),
        authErr: q(".ic-auth-err"), authSub: q(".ic-auth-sub"),
      },
      ready: false,
    };
    const mine = M;
    const E = M.el;
    q(".mh h2").textContent = opts.title || "Schedule Teams meeting";
    if (opts.context) E.ctx.appendChild(opts.context); else E.ctx.style.display = "none";
    E.subj.value = opts.subject || "";
    if (opts.subjectPlaceholder) E.subj.placeholder = opts.subjectPlaceholder;
    E.subj.addEventListener("input", () => { if (M) M.subjEdited = true; });
    E.date.value = todayStr();
    E.time.value = nextHalfHour();
    E.body.value = opts.body || "";
    if (opts.bodyRows) E.body.rows = opts.bodyRows;
    if (opts.bodyPlaceholder) E.body.placeholder = opts.bodyPlaceholder;

    q(".mx").addEventListener("click", close);
    q(".cancel").addEventListener("click", close);
    E.go.addEventListener("click", createMeeting);
    [E.date, E.time, E.dur].forEach((x) => x.addEventListener("change", () => refreshAssistant()));
    E.room.addEventListener("change", () => refreshAssistant());
    E.authBtn.addEventListener("click", connect);
    wireAttendees();
    buildLegend();

    // The whole form is gated behind a Microsoft connection: probe silently first,
    // and only reveal the form (and load rooms/people/free-busy) once authenticated.
    setAuthState("checking");
    checkConnection();

    return {
      close: () => { if (M === mine) close(); },
      // For a subject that depends on something still loading: fill it in unless
      // the user has already typed their own.
      setSubjectIfUntouched: (text) => { if (M === mine && !M.subjEdited && text) M.el.subj.value = text; },
    };
  }

  // ---- auth gate -------------------------------------------------------------
  // States: "checking" (silent probe, nothing clickable) · "needauth" (the big
  // Connect button is the only control) · "connecting" (interactive sign-in in
  // flight) · "ready" (gate hidden, form live). The form and the footer's Create
  // button stay disabled until "ready".
  function setAuthState(state, detail) {
    if (!M) return;
    M.authState = state;
    const E = M.el;
    const ready = state === "ready";
    E.form.style.display = ready ? "" : "none";
    E.auth.style.display = ready ? "none" : "";
    E.go.disabled = !ready;
    E.auth.classList.toggle("busy", state === "checking" || state === "connecting");
    E.authBtn.style.display = (state === "needauth" || state === "connecting") ? "" : "none";
    E.authBtn.disabled = state !== "needauth";
    E.authErr.textContent = (state === "needauth" && detail && detail.error) ? detail.error : "";
    E.authSub.textContent = "";
    if (state === "checking") { E.authMsg.textContent = "Checking your Microsoft connection…"; }
    else if (state === "connecting") { E.authLabel.textContent = "Connecting…"; E.authMsg.textContent = "Opening Microsoft sign-in…"; }
    else if (state === "needauth") {
      E.authLabel.textContent = "Connect & verify access";
      E.authMsg.textContent = "Connect your Microsoft account to schedule this meeting.";
      if (detail && detail.hint) E.authSub.textContent = detail.hint;
    }
  }

  // Silent check on open — if a cached/refreshable token still works, skip straight
  // to the form; otherwise show the Connect button.
  async function checkConnection() {
    const mine = M;
    const r = await ask(M.host, "status");
    if (M !== mine || M.authState === "ready") return;
    if (r && r.ok && r.authenticated) onAuthenticated(r.user);
    else setAuthState("needauth", r || {});
  }

  // Big-button handler: interactive sign-in + capability probe.
  async function connect() {
    if (!M) return;
    const mine = M;
    setAuthState("connecting");
    const r = await ask(M.host, "connect");
    if (M !== mine) return;
    if (!r || !r.ok) { setAuthState("needauth", { error: (r && r.error) || "Sign-in failed. Please try again." }); return; }
    onAuthenticated(r.result && r.result.user, r.result);
  }

  // Reveal the form and kick off the data-loading init (rooms, free/busy, default
  // attendees). Runs once, whether auth came from the silent probe or Connect.
  function onAuthenticated(user, verifyResult) {
    if (!M || M.ready) return;
    M.ready = true;
    M.user = user || null;
    setAuthState("ready");
    // If the sign-in probe flagged rooms as unavailable (admin consent), note it
    // once the room list comes back empty — handled in loadRooms via M.roomsHint.
    if (verifyResult && verifyResult.rooms && !verifyResult.rooms.ok) M.roomsHint = "Rooms need an M365 admin to consent (Place.Read.All).";
    loadDefaultAttendees();
    loadRecord();
    loadRooms();
    refreshAssistant();
  }

  // Default attendees from the host — add as emails, then resolve each to its
  // 365-contact display name.
  async function loadDefaultAttendees() {
    const mine = M;
    let defs = [];
    try { defs = (typeof M.host.defaultAttendees === "function" && (await M.host.defaultAttendees())) || []; } catch (e) { defs = []; }
    if (M !== mine || !M.ready) return;
    defs = defs.filter(Boolean);
    for (const em of defs) addChip(em, em);
    resolveChipNames(defs);
  }

  async function autoRecordDefault(host) {
    try { return typeof host.autoRecord === "function" ? (await host.autoRecord()) !== false : true; } catch (e) { return true; }
  }
  // A host that can remember the choice gets a box for it in the form.
  async function loadRecord() {
    const mine = M;
    if (typeof M.host.setAutoRecord !== "function") return;
    const on = await autoRecordDefault(M.host);
    if (M !== mine) return;
    M.el.recBox.checked = on;
    M.el.rec.style.display = "";
    M.el.recBox.addEventListener("change", () => { try { mine.host.setAutoRecord(mine.el.recBox.checked); } catch (e) { /* not remembered */ } });
  }

  // ---- attendees + autocomplete ----------------------------------------------
  function wireAttendees() {
    const E = M.el;
    E.chips.addEventListener("click", (e) => { if (e.target === E.chips) E.attInput.focus(); });
    let t = null;
    E.attInput.addEventListener("input", () => {
      clearTimeout(t);
      const v = E.attInput.value.trim();
      if (v.length < 2) { hideAC(); return; }
      t = setTimeout(() => searchPeople(v), 250);
    });
    E.attInput.addEventListener("keydown", (e) => {
      if (!M) return;
      if (e.key === "Enter") {
        e.preventDefault();
        if (M.acIndex >= 0 && M.acItems[M.acIndex]) { const p = M.acItems[M.acIndex]; addChip(p.email, p.name); }
        else { const v = E.attInput.value.trim(); if (isEmail(v)) addChip(v, v); }
        E.attInput.value = ""; hideAC();
      } else if (e.key === "ArrowDown") { e.preventDefault(); moveAC(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); moveAC(-1); }
      else if (e.key === "Escape") { hideAC(); }
      else if (e.key === "Backspace" && !E.attInput.value && M.att.length) { removeChip(M.att[M.att.length - 1]); }
    });
    M.onDocClick = (e) => { if (M && !M.el.chips.contains(e.target)) hideAC(); };
    document.addEventListener("click", M.onDocClick, true);
  }

  async function searchPeople(q) {
    if (!M) return;
    const mine = M;
    const r = await ask(M.host, "peopleSearch", q);
    if (M !== mine) return;
    const people = (r && r.ok && r.people) || [];
    // Drop ones already added.
    M.acItems = people.filter((p) => !M.att.includes(p.email.toLowerCase()));
    M.acIndex = -1;
    const ac = M.el.ac;
    ac.innerHTML = "";
    if (!M.acItems.length) { hideAC(); return; }
    M.acItems.forEach((p) => {
      const d = document.createElement("div");
      d.innerHTML = `<div class="nm"></div><div class="em"></div>`;
      d.querySelector(".nm").textContent = p.name;
      d.querySelector(".em").textContent = p.email;
      d.addEventListener("click", () => { addChip(p.email, p.name); M.el.attInput.value = ""; hideAC(); M.el.attInput.focus(); });
      ac.appendChild(d);
    });
    ac.classList.add("show");
  }
  function moveAC(dir) {
    if (!M.acItems.length) return;
    M.acIndex = (M.acIndex + dir + M.acItems.length) % M.acItems.length;
    [...M.el.ac.children].forEach((c, i) => c.classList.toggle("on", i === M.acIndex));
  }
  function hideAC() { if (M) { M.el.ac.classList.remove("show"); M.acIndex = -1; } }

  function chipFor(key) { return M.el.chips.querySelector(`.ic-chip[data-email="${CSS.escape(key)}"]`); }

  function addChip(email, name) {
    email = (email || "").trim(); if (!email) return;
    const key = email.toLowerCase();
    if (M.att.includes(key)) return;
    M.att.push(key);
    const chip = document.createElement("span");
    chip.className = "ic-chip";
    chip.dataset.email = key;
    const b = document.createElement("b"); b.textContent = name || email; b.title = email;
    const x = document.createElement("span"); x.className = "x"; x.textContent = "×";
    x.addEventListener("click", () => removeChip(key));
    chip.append(b, x);
    M.el.chips.insertBefore(chip, M.el.attInput);
    scheduleAssistant();
  }
  function removeChip(key) {
    M.att = M.att.filter((e) => e !== key);
    const c = chipFor(key);
    if (c) c.remove();
    scheduleAssistant();
  }

  // Replace a chip's email label with the matching 365-contact name (default
  // attendees are stored as bare emails).
  async function resolveChipNames(emails) {
    const mine = M;
    for (const em of emails) {
      const r = await ask(mine.host, "peopleSearch", em);
      if (M !== mine) return;
      const key = em.toLowerCase();
      const p = r && r.ok && (r.people || []).find((x) => (x.email || "").toLowerCase() === key);
      if (p && p.name && p.name.toLowerCase() !== key) {
        const c = chipFor(key);
        if (c) c.querySelector("b").textContent = p.name;
      }
    }
  }

  // ---- rooms -----------------------------------------------------------------
  async function loadRooms() {
    const mine = M;
    const r = await ask(M.host, "listRooms");
    if (M !== mine) return;
    M.rooms = (r && r.ok && r.rooms) || [];
    const sel = M.el.room;
    sel.innerHTML = "";
    const none = document.createElement("option"); none.value = ""; none.textContent = M.rooms.length ? "(no room)" : "(no rooms available)";
    sel.appendChild(none);
    for (const rm of M.rooms) {
      const o = document.createElement("option");
      o.value = rm.email;
      o.textContent = rm.name + (rm.capacity ? ` (${rm.capacity})` : "") + (rm.floor ? " · " + rm.floor : "");
      sel.appendChild(o);
    }
    if (!r || !r.ok) { none.textContent = M.roomsHint || M.host.roomsUnavailable || "(rooms unavailable)"; }
    else if (!M.rooms.length && M.roomsHint) { none.textContent = M.roomsHint; }
  }
  function roomEmail() { return M.el.room.value || ""; }
  function roomName() { const o = M.el.room.selectedOptions[0]; return o ? o.textContent : ""; }

  // ---- scheduling assistant (free/busy) --------------------------------------
  function buildLegend() {
    M.el.legend.innerHTML = Object.keys(AV_LABEL).map((k) =>
      `<span><i style="background:${AV_COLOR[k]}"></i>${AV_LABEL[k]}</span>`).join("");
  }
  let saTimer = null;
  function scheduleAssistant() { clearTimeout(saTimer); saTimer = setTimeout(refreshAssistant, 350); }

  async function refreshAssistant() {
    if (!M || !M.ready) return;
    const mine = M;
    const emails = M.att.slice();
    const rm = roomEmail(); if (rm) emails.push(rm);
    const date = M.el.date.value;
    renderAssistant(date, emails, null); // show grid immediately (loading tint)
    if (!emails.length || !date) return;
    const start = `${date}T${pad(DAY_START)}:00:00`;
    const end = `${date}T${pad(DAY_END)}:00:00`;
    const r = await ask(M.host, "getSchedule", { emails, start, end, interval: SLOT_MIN });
    if (M !== mine || M.el.date.value !== date) return;
    const map = {};
    if (r && r.ok) for (const s of r.schedules || []) map[(s.email || "").toLowerCase()] = s.availabilityView || "";
    renderAssistant(date, emails, map);
  }

  function renderAssistant(date, emails, map) {
    const n = slotCount();
    const { startIdx, len } = slotRange(M.el.time.value, M.el.dur.value);
    const nameFor = (em) => {
      const chip = chipFor(em.toLowerCase());
      if (chip) return chip.querySelector("b").textContent;
      const rm = M.rooms.find((r) => r.email.toLowerCase() === em.toLowerCase());
      return rm ? "🚪 " + rm.name : em;
    };
    let html = "<table><tr><th class='who'>Attendee</th>";
    for (let i = 0; i < n; i++) html += `<th>${slotLabel(i)}</th>`;
    html += "</tr>";
    if (!emails.length) {
      html += `<tr><td class="who" style="color:var(--ic-fg-3, #94a3b8)">Add attendees to see availability</td><td colspan="${n}"></td></tr>`;
    }
    for (const em of emails) {
      const av = map ? (map[em.toLowerCase()] || "") : "";
      html += `<tr><td class="who" title="${esc(em).replace(/"/g, "&quot;")}">${esc(nameFor(em))}</td>`;
      for (let i = 0; i < n; i++) {
        const ch = av.charAt(i);
        const bg = map ? (AV_COLOR[ch] || "var(--ic-bg, #fff)") : "var(--ic-bg-2, #f1f5f9)";
        const sel = i >= startIdx && i < startIdx + len ? " sel" : "";
        html += `<td class="cell${sel}" data-i="${i}" style="background:${bg}"></td>`;
      }
      html += "</tr>";
    }
    html += "</table>";
    M.el.sa.innerHTML = html;
    M.el.sa.querySelectorAll("td.cell").forEach((td) => {
      td.addEventListener("click", () => {
        M.el.time.value = slotTime(Number(td.dataset.i));
        renderAssistant(date, emails, map); // repaint selection
      });
    });
  }

  // ---- create ----------------------------------------------------------------
  async function createMeeting() {
    if (!M) return;
    const mine = M;
    const E = M.el, opts = M.opts;
    if (!M.att.length) { setMsg("Add at least one attendee.", true); return; }
    if (!E.date.value || !E.time.value) { setMsg("Pick a date and start time.", true); return; }
    if (opts.requireSubject && !E.subj.value.trim()) { setMsg("Enter a subject.", true); E.subj.focus(); return; }
    const { startISO, endISO } = meetingTimes(E.date.value, E.time.value, E.dur.value);
    const autoRecord = E.rec.style.display === "none" ? await autoRecordDefault(M.host) : E.recBox.checked;
    if (M !== mine) return;
    const meeting = {
      subject: E.subj.value.trim() || opts.fallbackSubject || "Meeting",
      bodyHtml: toHtmlBody(withTagline(E.body.value, opts.tagline)),
      startISO, endISO, timeZone: tzName(),
      attendees: M.att.map((em) => ({ email: em })),
      roomEmail: roomEmail(), roomName: roomName(),
      autoRecord,
    };
    E.go.disabled = true; setMsg("Creating the meeting…", false);
    const r = await ask(M.host, "createMeeting", meeting);
    if (M !== mine) return;
    E.go.disabled = false;
    if (!r || !r.ok) { setMsg("Couldn't create the meeting: " + ((r && r.error) || "unknown error"), true); return; }
    showDone(r.meeting || {});
  }
  function setMsg(t, err) { if (M) { M.el.msg.textContent = t; M.el.msg.style.color = err ? "var(--ic-danger, #b91c1c)" : "var(--ic-fg-2, #475569)"; } }

  function showDone(mtg) {
    const card = M.el.card;
    const body = card.querySelector(".mb");
    body.innerHTML = `<div class="ic-done"><div style="font-size:40px">✅</div>
      <div style="font-size:15px;font-weight:700;margin-top:4px">Meeting created &amp; invites sent</div>
      <div style="color:var(--ic-fg-2, #475569);margin-top:4px">The Teams invite is on your calendar and sent to the attendees${M.el.room.value ? " and room" : ""}.</div>
      <div class="ic-rec"></div>
      <div></div></div>`;
    const rec = body.querySelector(".ic-rec");
    if (mtg.autoRecord === true) { rec.textContent = "🔴 Auto-recording & transcription are on — AI notes will be generated."; rec.style.cssText = "color:var(--ic-ok, #157347);margin-top:6px;font-size:12.5px"; }
    else if (mtg.autoRecordError) { rec.textContent = "Note: couldn't enable auto-recording (" + mtg.autoRecordError + "). The meeting is still created."; rec.style.cssText = "color:var(--ic-warn, #b45309);margin-top:6px;font-size:12px"; }
    const wrap = body.querySelector(".ic-done div:last-child");
    if (mtg.joinUrl) { const a = document.createElement("a"); a.className = "j"; a.href = mtg.joinUrl; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Join Teams meeting"; wrap.appendChild(a); }
    if (mtg.webLink) { const a = document.createElement("a"); a.className = "j alt"; a.href = mtg.webLink; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Open in Outlook"; wrap.appendChild(a); }
    card.querySelector(".mf").innerHTML = '<span class="msg" style="flex:1"></span><button class="cancel go2">Done</button>';
    card.querySelector(".go2").addEventListener("click", close);
  }

  root.InnerCiderMeetings = {
    open, close, isOpen, ensureStyle, createTeamsButton,
    CAL_SVG, CAM_SVG,
    // pure helpers, exposed for tests
    util: { toHtmlBody, withTagline, meetingTimes, slotRange, slotCount, slotLabel, slotTime, nextHalfHour, isEmail },
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
