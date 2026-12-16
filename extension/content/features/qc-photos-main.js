/* InnerCider — MAIN-world Innergy query observer for the QC photos email
 *
 * The QC photos feature (content/features/qc-photos.js, isolated world) needs
 * three things Innergy's internal API serves: a project's Files tree, its
 * contacts, and a work order's details (the instructions that carry model,
 * quantity, material and finish). The internal query names aren't documented,
 * so the isolated side guesses first and also learns the real query from the
 * app's own traffic: this script watches the page's `query/run` calls and
 * forwards the request and its JSON answer for any query whose name looks
 * relevant (files, attachments, folders, contacts, project team, work orders). The isolated
 * side decides what each one is from its shape and replays it for other
 * projects. Read-only: nothing is changed, blocked or re-sent here.
 *
 * Runs in the MAIN world (document_start) because only the page's own
 * fetch/XMLHttpRequest see that traffic. Messages go to the same window with a
 * fixed source tag; the isolated side checks e.source === window.
 */

(() => {
  "use strict";

  if (window.__icQcSniff) return;
  window.__icQcSniff = true;

  const RUN_RE = /\/query\/run(\?|$)/i;
  const TYPE_RE = /attach|file|folder|document|contact|team|member|employee|staff|workorder|work_order/i;

  function queryFromUrl(url) {
    try {
      const u = new URL(url, location.origin);
      const q = u.searchParams.get("query");
      return q ? JSON.parse(q) : null;
    } catch (e) { return null; }
  }
  function queryFromBody(body) {
    if (typeof body !== "string") return null;
    try { return JSON.parse(body); } catch (e) { return null; }
  }

  // Relevant by name, or anything loaded on a project's Project Team tab
  // (whatever Innergy calls the team query).
  const wanted = (query) => !!query && typeof query === "object" &&
    (TYPE_RE.test(String(query.$type || "")) || /\/projectTeam\b/i.test(location.hash || ""));

  function forward(query, method, text) {
    if (!wanted(query)) return;
    let data;
    try { data = JSON.parse(text); } catch (e) { return; }
    try { window.postMessage({ source: "ic-qc-sniff", query, method, data }, location.origin); } catch (e) { /* uncloneable */ }
  }

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      if (RUN_RE.test(url)) {
        const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
        const query = method === "POST" ? queryFromBody(init && init.body) : queryFromUrl(url);
        if (wanted(query)) {
          p.then((r) => { if (r && r.ok) r.clone().text().then((t) => forward(query, method, t), () => {}); }, () => {});
        }
      }
    } catch (e) { /* never break the app's request */ }
    return p;
  };

  const OO = XMLHttpRequest.prototype.open, OS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    try { this.__icQcM = String(m || "GET").toUpperCase(); this.__icQcU = String(u || ""); } catch (e) { /* ignore */ }
    return OO.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (b) {
    try {
      if (RUN_RE.test(this.__icQcU || "")) {
        const method = this.__icQcM || "GET";
        const query = method === "POST" ? queryFromBody(b) : queryFromUrl(this.__icQcU);
        if (wanted(query)) {
          const xhr = this;
          xhr.addEventListener("load", () => {
            try {
              if (xhr.status >= 200 && xhr.status < 300 && (xhr.responseType === "" || xhr.responseType === "text")) forward(query, method, xhr.responseText);
            } catch (e) { /* ignore */ }
          });
        }
      }
    } catch (e) { /* ignore */ }
    return OS.apply(this, arguments);
  };
})();
