/* InnerCider — background: Draft PO Email feature
 *
 * Gets the PDF that the content script triggered ("Generate PDF" or "Export
 * Custom PDF", per the Options setting) onto
 * disk, then forwards its path plus the email subject/body/recipient to the
 * native messaging host (com.innergy.mailer), which drafts the email in the
 * user's chosen mail app.
 *
 * Two ways the PDF arrives, both ending in deliver():
 *   • EXPORT_PDF_URL — the normal path. The content script's MAIN-world hook
 *     caught the PDF URL Innergy opens via window.open and handed it over, so we
 *     fetch it ourselves with chrome.downloads.download(). That works under
 *     either Chrome PDF setting, because the "open PDFs in Chrome" preference
 *     governs navigations, not the downloads API.
 *   • downloads.onChanged — the original path, now only a fallback. It cannot
 *     race the path above: a captured export is suppressed before it ever
 *     reaches the network stack, so no download event exists to see. It fires
 *     only if the hook misses the export entirely (Innergy switching away from
 *     window.open, say) AND the user's setting is "download PDFs" — the one
 *     combination that still produces a download on its own.
 * Whichever runs claims the pending job by clearing it first, so the file
 * downloads that follow (the PDF itself, then any PO attachments) find nothing
 * pending and are ignored rather than re-entering the flow.
 */

import { dbg, getDebugTab, setDebugTab } from "../shared/log.js";
import { setPending, getPending, clearPending } from "../shared/session.js";
import { sendNative } from "../shared/native.js";
import { sendPoEmail } from "./graph-send.js";

const ARM_TIMEOUT_MS = 120_000; // ignore stale arms older than this

// Mail app used when nothing is saved: Outlook on the web (compose & send here),
// valid on every OS. Keep in sync with options.js DEFAULT_APP.
const DEFAULT_MAIL_APP = "outlook_web_modal";

// Resolve the configured mail app, treating a value from another OS as unset.
// `outlook_web_modal` (the in-page compose + Graph send) is valid on every OS.
async function resolveMailApp() {
  const stored = await chrome.storage.local.get("mailApp");
  const ua = navigator.userAgent;
  const isWindows = ua.includes("Windows");
  const isLinux = !isWindows && /Linux|X11/.test(ua) && !/Android|CrOS/.test(ua);
  const os = isWindows ? "win" : isLinux ? "linux" : "mac";
  const defaultApp = DEFAULT_MAIL_APP;
  const OS_APPS = {
    win: ["outlook_classic", "outlook_new", "outlook_web_modal"],
    linux: ["outlook_web", "linux_mail", "outlook_web_modal"],
    mac: ["mail", "outlook", "outlook_web_modal"],
  };
  return OS_APPS[os].includes(stored.mailApp) ? stored.mailApp : defaultApp;
}

// Escape plain text and turn newlines into <br> for an HTML email body.
function textToHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
}

// Fetch a URL and return it as a Graph fileAttachment { name, bytesBase64,
// contentType }. SAS-signed Azure blob URLs (the exported PDF) are public GETs;
// PO files on app.innergy.com need the session cookie (withCreds).
async function fetchAttachment(url, name, withCreds) {
  const r = await fetch(url, withCreds ? { credentials: "include" } : {});
  if (!r.ok) throw new Error("fetch " + r.status);
  const buf = await r.arrayBuffer();
  // Graph inline attachments must share one <4 MB message; guard per file.
  if (buf.byteLength > 3 * 1024 * 1024) throw new Error("file too large to send inline (>3 MB)");
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  let fname = name;
  if (!fname) {
    try { fname = decodeURIComponent(new URL(url).pathname.split("/").pop()) || "attachment.pdf"; } catch { fname = "attachment.pdf"; }
  }
  const ct = (r.headers.get("content-type") || "application/octet-stream").split(";")[0];
  return { name: fname, bytesBase64: btoa(bin), contentType: ct };
}

// Fetch the PDF (and any PO files) and send the email through Graph, then report
// the outcome to the compose modal via MAIL_RESULT.
async function deliverViaGraph(pdfUrl, pending) {
  try {
    const { azureClientId, emailSignatureHtml } = await chrome.storage.local.get(["azureClientId", "emailSignatureHtml"]);
    const atts = [await fetchAttachment(pdfUrl, null, false)];
    for (const f of pending.files || []) {
      try { atts.push(await fetchAttachment(f.url, f.name, true)); }
      catch (e) { dbg("PO file skipped", { name: f.name, error: String(e) }); }
    }
    // With a saved signature, send HTML so it renders formatted; the plain body
    // becomes <br>-joined text above it.
    const bodyHtml = emailSignatureHtml
      ? textToHtml(pending.body) + "<br><br>" + emailSignatureHtml
      : null;
    const r = await sendPoEmail({
      clientId: azureClientId, subject: pending.subject, body: pending.body, bodyHtml,
      recipients: pending.recipients, attachments: atts,
    });
    if (r.ok) {
      const extra = atts.length - 1;
      const suffix = extra > 0 ? ` (+${extra} PO file${extra === 1 ? "" : "s"})` : "";
      report(pending.tabId, true, `Email sent via Outlook on the web${suffix}.`);
    } else {
      report(pending.tabId, false, `Send failed: ${r.error}`);
    }
  } catch (e) {
    report(pending.tabId, false, `Send failed: ${e.message || e}`);
  }
}

// Fallback-path matching only (the EXPORT_PDF_URL path knows exactly which file
// it fetched). A download event carries no link back to the click that caused
// it, so we accept the first PDF that completes AFTER the button arm.
function isPdf(item) {
  if (!item) return false;
  if (item.mime && /pdf/i.test(item.mime)) return true;
  return !!item.filename && /\.pdf$/i.test(item.filename);
}

// Best-effort log detail: did the filename include the exact PO number?
// (Innergy's export names it e.g. PO-100005_INNERGYDefault_….pdf, but a
// report layout could name it otherwise — informational only, never a gate.)
function filenameContainsDocNumber(docNumber, path) {
  if (!path || !docNumber) return false;
  const escaped = String(docNumber).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped + "(?!\\d)", "i").test(path.split(/[\\/]/).pop());
}

// chrome.runtime.onMessage handler for EXPORT_AND_MAIL, arms the download watch.
export function handleExportAndMail(msg, sender, sendResponse) {
  resolveMailApp()
    .then((mailApp) =>
      setPending({
        subject: msg.subject,
        body: msg.body,
        recipients: Array.isArray(msg.recipients) ? msg.recipients : [],
        docNumber: msg.docNumber || "",
        files: Array.isArray(msg.files) ? msg.files : [],
        tabId: sender.tab ? sender.tab.id : null,
        mailApp,
        ts: Date.now(),
      })
    )
    .then(() => {
      dbg("armed for", msg.docNumber);
      sendResponse({ armed: true });
    })
    .catch((e) => {
      console.error("[InnerCider] Failed to arm:", e);
      sendResponse({ armed: false });
    });
}

// chrome.downloads.onChanged handler entry point, called for every completed download.
export async function handleCompletedDownload(downloadId) {
  const pending = await getPending();
  if (!pending) {
    dbg("download completed but NOT armed (no pending state)", { downloadId });
    return;
  }
  if (getDebugTab() == null) setDebugTab(pending.tabId); // worker may have restarted
  if (Date.now() - pending.ts > ARM_TIMEOUT_MS) {
    dbg("pending arm is stale; clearing");
    await clearPending();
    return;
  }

  const results = await chrome.downloads.search({ id: downloadId });
  const item = results && results[0];
  const path = item && item.filename;
  const startedMs = item && item.startTime ? Date.parse(item.startTime) : NaN;
  dbg("completed download", {
    path,
    mime: item && item.mime,
    startTime: item && item.startTime,
    expectedDoc: pending.docNumber,
  });

  if (!isPdf(item)) {
    dbg("ignored: not a PDF", path);
    return;
  }
  // Reject downloads that began before we armed (a 2s grace covers clock skew).
  if (!Number.isNaN(startedMs) && startedMs < pending.ts - 2000) {
    dbg("ignored: download predates the button click", path);
    return;
  }

  await clearPending();
  dbg(
    filenameContainsDocNumber(pending.docNumber, path)
      ? "matched PDF (filename contains the document number)"
      : "matched PDF (export download after click)",
    path
  );

  // The compose-and-send path needs the PDF's URL (to fetch bytes), which this
  // download-only fallback doesn't have. It almost never fires for this path
  // (the window.open capture runs first); if it does, ask the user to retry.
  if (pending.mailApp === "outlook_web_modal") {
    report(pending.tabId, false, "Couldn't capture the PDF to send. Try again.");
    return;
  }

  await deliver(path, pending);
}

// chrome.runtime.onMessage handler for EXPORT_PDF_URL: the content script's
// window.open hook caught the export's PDF URL, so download it directly rather
// than waiting for a download event that only fires under one PDF setting.
export async function handleExportPdfUrl(msg, sender, sendResponse) {
  const pending = await getPending();
  if (!pending) {
    dbg("export URL arrived but NOT armed (no pending state)", { url: msg.url });
    sendResponse({ ok: false });
    return;
  }
  if (getDebugTab() == null) setDebugTab(pending.tabId); // worker may have restarted
  if (Date.now() - pending.ts > ARM_TIMEOUT_MS) {
    dbg("pending arm is stale; clearing");
    await clearPending();
    sendResponse({ ok: false });
    return;
  }
  let url;
  try {
    url = new URL(msg.url);
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:") {
    dbg("ignored: export URL is not https", { url: msg.url });
    sendResponse({ ok: false });
    return;
  }

  // Claim the job before the slow part so the downloads watcher can't also run it.
  await clearPending();
  dbg("matched PDF (captured from window.open)", msg.url);
  sendResponse({ ok: true });

  // Compose-and-send path: fetch the bytes and send via Graph, no disk, no host.
  if (pending.mailApp === "outlook_web_modal") {
    await deliverViaGraph(msg.url, pending);
    return;
  }

  try {
    // No filename: Chrome derives it from the URL path, which already carries
    // the PO number (e.g. PO-100005_INNERGYDefault_….pdf).
    const path = await downloadAndWait(msg.url);
    if (!path) throw new Error("download produced no file");
    await deliver(path, pending);
  } catch (e) {
    dbg("exported PDF download failed", String(e));
    report(pending.tabId, false, `Couldn't download the exported PDF: ${e.message || e}`);
  }
}

// Attach any PO files alongside the exported PDF, then hand the lot to the host.
async function deliver(pdfPath, pending) {
  const attachments = [pdfPath];
  const files = pending.files || [];
  if (files.length) {
    dbg(`downloading ${files.length} PO file(s)`, files.map((f) => f.name));
    for (const f of files) {
      try {
        const fpath = await downloadAndWait(f.url, f.name);
        if (fpath) {
          attachments.push(fpath);
          dbg("PO file downloaded", fpath);
        }
      } catch (e) {
        dbg("PO file download failed (skipping)", { name: f.name, error: String(e) });
      }
    }
  }

  await sendToHost(attachments, pending);
}

// Download a file by URL and resolve with its on-disk path once complete.
function downloadAndWait(url, name) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      { url, filename: name || undefined, conflictAction: "uniquify" },
      (id) => {
        if (chrome.runtime.lastError || id == null) {
          reject(new Error(chrome.runtime.lastError ? chrome.runtime.lastError.message : "no id"));
          return;
        }
        const finish = () =>
          chrome.downloads.search({ id }, (res) =>
            resolve(res && res[0] ? res[0].filename : null)
          );
        const onChanged = (delta) => {
          if (delta.id !== id) return;
          if (delta.state && delta.state.current === "complete") {
            chrome.downloads.onChanged.removeListener(onChanged);
            finish();
          } else if (delta.error) {
            chrome.downloads.onChanged.removeListener(onChanged);
            reject(new Error(delta.error.current));
          }
        };
        chrome.downloads.onChanged.addListener(onChanged);
        // In case it completed before the listener attached.
        chrome.downloads.search({ id }, (res) => {
          if (res && res[0] && res[0].state === "complete") {
            chrome.downloads.onChanged.removeListener(onChanged);
            finish();
          }
        });
      }
    );
  });
}

async function sendToHost(attachments, pending) {
  const stored = await chrome.storage.local.get(["mailApp", "azureClientId"]);
  // Match options.js: when nothing is saved yet, the default is OS-appropriate
  // (Windows → Outlook Classic, Linux → Outlook on the web, else Apple Mail).
  // Without this the label wrongly read "Apple Mail" on Windows. The UA checks
  // mirror options.js exactly — keep the two in sync.
  const ua = navigator.userAgent;
  const isWindows = ua.includes("Windows");
  const isLinux = !isWindows && /Linux|X11/.test(ua) && !/Android|CrOS/.test(ua);
  const os = isWindows ? "win" : isLinux ? "linux" : "mac";
  const defaultApp = { win: "outlook_classic", linux: "outlook_web", mac: "mail" }[os];
  // A saved value from another OS (copied profile, settings export) would be
  // truthy but unusable — the host would reject it with a confusing error. Treat
  // anything outside this OS's set as unset rather than forwarding it.
  const OS_APPS = {
    win: ["outlook_classic", "outlook_new"],
    linux: ["outlook_web", "linux_mail"],
    mac: ["mail", "outlook"],
  };
  const mailApp = OS_APPS[os].includes(stored.mailApp) ? stored.mailApp : defaultApp;
  const appLabel =
    mailApp === "outlook"         ? "Microsoft Outlook (Mac)" :
    mailApp === "outlook_classic" ? "Outlook Classic" :
    mailApp === "outlook_new"     ? "New Outlook" :
    mailApp === "outlook_web"     ? "Outlook on the web" :
    mailApp === "linux_mail"      ? "Default mail client" :
                                    "Apple Mail";
  // `toList` is the recipient list; `to` repeats its first address so a native
  // host that predates multi-recipient support still drafts to someone real
  // rather than choking on a joined string. Users update the extension and the
  // host in two separate steps, so one being older than the other is normal.
  const recipients = pending.recipients || [];
  const payload = {
    attachments,
    pdfPath: attachments[0],
    subject: pending.subject,
    body: pending.body,
    toList: recipients,
    to: recipients[0] || "",
    app: mailApp,
    clientId: stored.azureClientId || "",
  };
  dbg("calling sendNativeMessage", { app: mailApp, attachments, recipients: recipients.length });
  const response = await sendNative(payload);
  if (response.transportError) {
    dbg("native host error", response.error);
    report(pending.tabId, false, `Couldn't reach the Mail helper: ${response.error}`);
    return;
  }
  if (response && response.ok) {
    dbg("mail draft created", attachments);
    // The Linux host never opens a browser itself (a host spawned by Chromium has
    // no reliable claim on DISPLAY) — it hands back the draft's webLink instead.
    if (response.openUrl) {
      chrome.tabs.create({ url: response.openUrl });
    }
    const extra = attachments.length - 1;
    const suffix = extra > 0 ? ` (+${extra} PO file${extra === 1 ? "" : "s"})` : "";
    const message = response.message || `${appLabel} draft created${suffix}.`;
    report(pending.tabId, true, message);
  } else {
    const err = (response && response.error) || "Unknown error.";
    dbg("host reported failure", err);
    report(pending.tabId, false, `${appLabel} draft failed: ${err}`);
  }
}

// Surface the outcome on the Innergy page the user is looking at.
function report(tabId, ok, message) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, { type: "MAIL_RESULT", ok, message }, () => {
    void chrome.runtime.lastError; // tab may have navigated away; ignore
  });
}
