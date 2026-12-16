/* InnerCider — background: QC photos email via Microsoft Graph (host-free)
 *
 * The QC photos compose dialog (content/features/qc-photos.js) hands over the
 * recipients, subject, plain-text body and the chosen photos' URLs (the body
 * becomes HTML here, with the saved email signature under it). This worker:
 *   1. downloads each photo (Innergy file URLs need the session cookie; blob
 *      storage URLs are signed and public), optionally shrinking big images to
 *      a 2000 px JPEG with OffscreenCanvas so a dozen phone photos stay well
 *      under Exchange's message size limit;
 *   2. creates an Outlook draft (POST /me/messages) with To and CC;
 *   3. attaches each photo: small ones inline, anything over 3 MB through an
 *      upload session (the only way Graph accepts big attachments);
 *   4. sends the draft, or leaves it in Drafts and returns its Outlook link.
 * Progress lines go back to the tab as QC_PROGRESS messages.
 *
 * Uses its own token (getQcToken: User.Read, People.Read, Mail.ReadWrite,
 * Mail.Send) so PO-email and meeting users aren't re-prompted.
 *
 * Message types (router in background.js): QC_STATUS, QC_VERIFY,
 * QC_PEOPLE_SEARCH, QC_SEND.
 */

import { getQcToken } from "../shared/graph-identity.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const INLINE_MAX = 3 * 1024 * 1024; // Graph: attachments under 3 MB can be posted directly
const CHUNK = 320 * 1024 * 10;        // upload-session chunks must be multiples of 320 KiB
const MAX_EDGE = 2000;                // longest side after resizing
const RESIZABLE = /^image\/(jpeg|png|webp|bmp|gif)$/i;

async function clientId() {
  const d = await chrome.storage.local.get("azureClientId");
  return d.azureClientId || "";
}

async function gfetch(token, path, init) {
  const r = await fetch(path.startsWith("http") ? path : GRAPH + path, {
    ...init,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...(init && init.headers) },
  });
  let body = null;
  try { body = await r.json(); } catch (e) { /* 202 / no body */ }
  if (!r.ok) {
    const msg = (body && body.error && (body.error.message || body.error.code)) || ("HTTP " + r.status);
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  return body;
}

async function me(token) {
  const j = await gfetch(token, "/me?$select=displayName,mail,userPrincipalName");
  return { name: j.displayName || "", email: j.mail || j.userPrincipalName || "" };
}

async function peopleSearch(token, q) {
  const query = String(q || "").trim();
  if (!query) return [];
  const j = await gfetch(token, "/me/people?$search=" + encodeURIComponent('"' + query + '"') +
    "&$top=15&$select=displayName,scoredEmailAddresses");
  const out = [];
  for (const p of (j && j.value) || []) {
    const addr = (p.scoredEmailAddresses && p.scoredEmailAddresses[0] && p.scoredEmailAddresses[0].address) || "";
    if (addr) out.push({ name: p.displayName || addr, email: addr });
  }
  return out;
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Download one photo. Innergy-hosted URLs need the user's session cookie.
async function fetchPhoto(url) {
  const withCreds = /^https:\/\/app\.innergy\.com\//i.test(url);
  const r = await fetch(url, { credentials: withCreds ? "include" : "omit" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.blob();
}

// Shrink an image so its longest side is MAX_EDGE, as a JPEG. Returns the
// original blob when it's already small, isn't a format the browser can decode
// (HEIC, TIFF), or the result wouldn't be smaller.
async function maybeResize(blob, name) {
  if (!RESIZABLE.test(blob.type || "") && !/\.(jpe?g|png|webp|bmp|gif)$/i.test(name)) return { blob, name };
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch (e) { return { blob, name }; }
  const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  if (scale === 1 && blob.size < 1.5 * 1024 * 1024) { bmp.close(); return { blob, name }; }
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // PNG transparency → white, not black, in a JPEG
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const out = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  if (out.size >= blob.size) return { blob, name };
  return { blob: out, name: name.replace(/\.[^.]+$/, "") + ".jpg" };
}

async function attach(token, msgId, blob, name) {
  const contentType = blob.type || "application/octet-stream";
  if (blob.size < INLINE_MAX) {
    await gfetch(token, `/me/messages/${msgId}/attachments`, {
      method: "POST",
      body: JSON.stringify({
        "@odata.type": "#microsoft.graph.fileAttachment",
        name, contentType, contentBytes: toBase64(await blob.arrayBuffer()),
      }),
    });
    return;
  }
  const session = await gfetch(token, `/me/messages/${msgId}/attachments/createUploadSession`, {
    method: "POST",
    body: JSON.stringify({ AttachmentItem: { attachmentType: "file", name, size: blob.size, contentType } }),
  });
  const total = blob.size;
  for (let start = 0; start < total; start += CHUNK) {
    const end = Math.min(start + CHUNK, total);
    // The upload URL carries its own auth; an Authorization header makes it fail.
    const r = await fetch(session.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream", "Content-Range": `bytes ${start}-${end - 1}/${total}` },
      body: blob.slice(start, end),
    });
    if (!r.ok) throw new Error(`upload of ${name} failed (HTTP ${r.status})`);
  }
}

function recipients(list) {
  return (list || []).filter((r) => r && r.email).map((r) => ({ emailAddress: { address: r.email, name: r.name || r.email } }));
}

// Plain text → HTML (escaped, links clickable, line breaks kept), then the saved
// email signature (Options → Mail), as the PO email does.
function bodyToHtml(text, signatureHtml) {
  const html = String(text || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
    .replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
  return `<div>${html}</div>` + (signatureHtml ? "<br>" + signatureHtml : "");
}

async function sendQc(token, m, progress) {
  const photos = Array.isArray(m.photos) ? m.photos : [];
  const { emailSignatureHtml } = await chrome.storage.local.get("emailSignatureHtml");
  m.bodyHtml = bodyToHtml(m.body, emailSignatureHtml);
  progress("Creating the email…");
  const draft = await gfetch(token, "/me/messages", {
    method: "POST",
    body: JSON.stringify({
      subject: m.subject || "QC photos",
      body: { contentType: "HTML", content: m.bodyHtml || "" },
      toRecipients: recipients(m.to),
      ccRecipients: recipients(m.cc),
    }),
  });
  const failed = [];
  let n = 0;
  for (const p of photos) {
    n++;
    progress(`Attaching photo ${n} of ${photos.length}…`);
    try {
      let blob = await fetchPhoto(p.url);
      let name = p.name || `photo-${n}.jpg`;
      if (m.resize) ({ blob, name } = await maybeResize(blob, name));
      await attach(token, draft.id, blob, name);
    } catch (e) {
      failed.push(`${p.name || p.url}: ${(e && e.message) || e}`);
    }
  }
  if (m.mode === "draft") {
    return { sent: false, webLink: draft.webLink || "", failed };
  }
  if (failed.length && !m.sendWithFailures) {
    // Don't send a message that's missing photos; leave it in Drafts instead.
    return { sent: false, webLink: draft.webLink || "", failed, heldBack: true };
  }
  progress("Sending…");
  await gfetch(token, `/me/messages/${draft.id}/send`, { method: "POST" });
  return { sent: true, failed };
}

// ---- message handlers -------------------------------------------------------
function run(sendResponse, fn) {
  (async () => {
    try {
      const cid = await clientId();
      if (!cid) { sendResponse({ ok: false, error: "No Azure Client ID is set in Options." }); return; }
      sendResponse({ ok: true, ...(await fn(cid)) });
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e), status: e && e.status });
    }
  })();
}

// Silent check for the dialog's sign-in gate; never prompts.
export function handleQcStatus(msg, sender, sendResponse) {
  (async () => {
    try {
      const cid = await clientId();
      if (!cid) { sendResponse({ ok: true, authenticated: false, needsClientId: true, error: "No Azure Client ID is set in Options." }); return; }
      const token = await getQcToken(cid, false);
      sendResponse({ ok: true, authenticated: true, user: await me(token).catch(() => null) });
    } catch (e) {
      sendResponse({ ok: true, authenticated: false, error: String((e && e.message) || e) });
    }
  })();
}

// Interactive sign-in (consent), then confirm each capability.
export function handleQcVerify(msg, sender, sendResponse) {
  run(sendResponse, async (cid) => {
    const token = await getQcToken(cid, true);
    const probe = async (fn) => { try { await fn(); return { ok: true }; } catch (e) { return { ok: false, error: String(e.message || e) }; } };
    const user = await me(token).catch(() => null);
    return {
      user,
      result: {
        user,
        people: await probe(() => peopleSearch(token, "a")),
        drafts: await probe(() => gfetch(token, "/me/mailFolders/drafts?$select=id")),
      },
    };
  });
}

export function handleQcPeopleSearch(msg, sender, sendResponse) {
  run(sendResponse, async (cid) => ({ people: await peopleSearch(await getQcToken(cid, false), msg.q) }));
}

export function handleQcSend(msg, sender, sendResponse) {
  const tabId = sender && sender.tab ? sender.tab.id : null;
  const progress = (text) => { if (tabId != null) chrome.tabs.sendMessage(tabId, { type: "QC_PROGRESS", text }).catch(() => {}); };
  run(sendResponse, async (cid) => ({ result: await sendQc(await getQcToken(cid, false), msg.email || {}, progress) }));
}
