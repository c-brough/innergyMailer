#!/usr/bin/env python3
"""InnerCider native messaging host (Linux, incl. Raspberry Pi OS / ARM).

Reads one message from Chromium over stdin (4-byte little-endian length prefix +
UTF-8 JSON) and drafts a PO email with the exported PDF attached. Two routes:

  app = "outlook_web"  -> Microsoft Graph API. Creates the draft in the user's
                          Microsoft 365 mailbox and hands the webLink back to
                          the extension, which opens it in a new tab (Outlook on
                          the web). Needs `msal` + `requests` and a one-time
                          device-code sign-in. This is the primary Linux route:
                          Linux has no Outlook desktop app and Raspberry Pi OS
                          ships no mail client at all.
  app = "linux_mail"   -> hands off to `xdg-email`, i.e. whatever desktop mail
                          client is registered for mailto: links (Thunderbird,
                          Evolution, Geary). Requires a client to actually be
                          installed; the host refuses rather than opening an
                          attachment-less compose window.

Unlike the macOS and Windows hosts, this one never opens a browser itself — it
returns `openUrl` and lets the extension's background service worker call
chrome.tabs.create(). A native-messaging host spawned by the browser has no
reliable claim on DISPLAY, and the extension can always open a tab.

Message in:  {"attachments": [...], "subject": "...", "body": "...", "to": "...",
              "app": "outlook_web" | "linux_mail", "clientId": "..."}
             or {"action": "auth_start", "clientId": "..."}
             or {"action": "auth_complete"}
Message out: {"ok": true, ...} or {"ok": false, "error": "..."}

NOTE: stdout is reserved for the native-messaging protocol. All diagnostics go
to host.log beside this script, never to stdout.
"""

import io
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import traceback
import urllib.request
import zipfile

AUTHORITY = "https://login.microsoftonline.com/common"
SCOPES = ["Mail.ReadWrite"]

# "outlook_new" is the value Windows installs already have saved in
# chrome.storage.local for the Graph route. Accept it here too so a shared
# profile (or a copied settings export) doesn't fall through to an error.
GRAPH_APPS = ("outlook_web", "outlook_new")
XDG_APPS = ("linux_mail",)


def _base_dir():
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.abspath(__file__))


BASE_DIR = _base_dir()
LOG_PATH = os.path.join(BASE_DIR, "host.log")
CACHE_PATH = os.path.join(BASE_DIR, "graph_token_cache.json")
PENDING_PATH = os.path.join(BASE_DIR, "auth_pending.json")


def log(message):
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(message.rstrip() + "\n")
    except Exception:
        pass


def read_message():
    raw_length = sys.stdin.buffer.read(4)
    if len(raw_length) < 4:
        return None
    (length,) = struct.unpack("<I", raw_length)
    data = sys.stdin.buffer.read(length)
    return json.loads(data.decode("utf-8"))


def send_message(obj):
    encoded = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


# --- Self-update -------------------------------------------------------------
GITHUB_REPO = "c-brough/innergyMailer"
EXTRA_EXTENSION_DIRS = []


def _extension_target():
    candidates = [os.path.join(BASE_DIR, "extension")] + list(EXTRA_EXTENSION_DIRS)
    for c in candidates:
        if c and os.path.isfile(os.path.join(c, "manifest.json")):
            return c
    return candidates[0]


def _ssl_context():
    """TLS context that verifies against a working trust store, so HTTPS
    downloads don't fail with CERTIFICATE_VERIFY_FAILED on Pythons lacking a
    default CA bundle or behind a corporate TLS-inspection proxy: prefer the OS
    trust store (truststore), then certifi's bundle, then the system default."""
    import ssl
    try:
        import truststore
        return truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    except Exception:
        pass
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


# Chrome/Edge record where an unpacked extension was loaded from in each
# profile's (Secure) Preferences. The update must land THERE: if it goes to some
# other copy (e.g. the installer's folder while Chrome still loads an older copy
# from Program Files or Downloads), chrome.runtime.reload() just reloads the old
# files and the version never changes.
DEFAULT_EXTENSION_ID = "akplcachdkpchhcacbbbnkgbfnfgifbn"


def _caller_extension_id():
    # Chrome passes the calling origin ("chrome-extension://<id>/") as an argv.
    for arg in sys.argv[1:]:
        m = re.match(r"^chrome-extension://([a-p]{32})/?$", arg or "")
        if m:
            return m.group(1)
    return DEFAULT_EXTENSION_ID


def _browser_user_data_dirs():
    home = os.path.expanduser("~")
    if sys.platform.startswith("win"):
        local = os.environ.get("LOCALAPPDATA") or os.path.join(home, "AppData", "Local")
        rels = [
            ("Google", "Chrome"), ("Google", "Chrome Beta"), ("Google", "Chrome Dev"),
            ("Google", "Chrome SxS"), ("Microsoft", "Edge"), ("Microsoft", "Edge Beta"),
            ("Microsoft", "Edge Dev"), ("BraveSoftware", "Brave-Browser"), ("Chromium",),
        ]
        return [os.path.join(local, *(r + ("User Data",))) for r in rels]
    if sys.platform == "darwin":
        base = os.path.join(home, "Library", "Application Support")
        rels = [
            ("Google", "Chrome"), ("Google", "Chrome Beta"), ("Google", "Chrome Dev"),
            ("Google", "Chrome Canary"), ("Microsoft Edge",), ("Microsoft Edge Beta",),
            ("BraveSoftware", "Brave-Browser"), ("Chromium",),
        ]
        return [os.path.join(base, *r) for r in rels]
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
    rels = [
        ("google-chrome",), ("google-chrome-beta",), ("google-chrome-unstable",),
        ("chromium",), ("microsoft-edge",), ("microsoft-edge-beta",),
        ("BraveSoftware", "Brave-Browser"),
    ]
    return [os.path.join(base, *r) for r in rels]


def _loaded_extension_dirs(ext_id):
    """Folders the browser(s) actually load this unpacked extension from."""
    found, seen = [], set()
    for root in _browser_user_data_dirs():
        try:
            profiles = os.listdir(root)
        except OSError:
            continue
        for profile in profiles:
            for fname in ("Secure Preferences", "Preferences"):
                pref = os.path.join(root, profile, fname)
                if not os.path.isfile(pref):
                    continue
                try:
                    with open(pref, "r", encoding="utf-8") as fh:
                        data = json.load(fh)
                except Exception:
                    continue
                s = ((data.get("extensions") or {}).get("settings") or {}).get(ext_id)
                if not isinstance(s, dict):
                    continue
                path = s.get("path")
                # location 4 = unpacked ("Load unpacked"); packed installs keep a
                # relative path inside the profile and aren't ours to rewrite.
                if not path or s.get("location") not in (4, None) or not os.path.isabs(path):
                    continue
                if not os.path.isfile(os.path.join(path, "manifest.json")):
                    continue
                key = os.path.normcase(os.path.abspath(path))
                if key not in seen:
                    seen.add(key)
                    found.append(path)
    return found


def _replace_dir(src, target):
    """Copy src over target, keeping the old copy until the swap succeeds."""
    parent = os.path.dirname(target) or "."
    os.makedirs(parent, exist_ok=True)
    staged = target + ".new"
    backup = target + ".bak"
    for p in (staged, backup):
        if os.path.isdir(p):
            shutil.rmtree(p, ignore_errors=True)
    shutil.copytree(src, staged)
    try:
        if os.path.isdir(target):
            os.rename(target, backup)
        try:
            os.rename(staged, target)
        except Exception:
            if os.path.isdir(backup) and not os.path.isdir(target):
                os.rename(backup, target)  # roll back
            raise
    finally:
        shutil.rmtree(staged, ignore_errors=True)
    shutil.rmtree(backup, ignore_errors=True)


def update_extension(branch):
    """Download extension/ for `branch` from GitHub and replace every folder the
    browser loads InnerCider from (falling back to the installer's copy when no
    browser profile lists one). Returns {version, paths, failed}."""
    branch = (branch or "main").strip()
    if not re.match(r"^[A-Za-z0-9._/\-]+$", branch):
        raise ValueError("invalid branch name")
    targets = _loaded_extension_dirs(_caller_extension_id()) or [_extension_target()]
    url = "https://codeload.github.com/%s/zip/refs/heads/%s" % (GITHUB_REPO, branch)
    log("update: downloading %s -> %s" % (url, "; ".join(targets)))
    req = urllib.request.Request(url, headers={"User-Agent": "InnerCider-Updater"})
    with urllib.request.urlopen(req, timeout=60, context=_ssl_context()) as resp:
        blob = resp.read()
    zf = zipfile.ZipFile(io.BytesIO(blob))
    tmp = tempfile.mkdtemp(prefix="innercider-upd-")
    try:
        zf.extractall(tmp)
        tops = [n for n in os.listdir(tmp) if os.path.isdir(os.path.join(tmp, n))]
        if not tops:
            raise RuntimeError("empty download")
        src_ext = os.path.join(tmp, tops[0], "extension")
        if not os.path.isdir(src_ext):
            raise RuntimeError("no extension/ folder in the download")
        with open(os.path.join(src_ext, "manifest.json"), "r", encoding="utf-8") as fh:
            new_version = json.load(fh).get("version")
        updated, failed = [], []
        for target in targets:
            try:
                _replace_dir(src_ext, target)
                updated.append(target)
            except Exception as exc:
                log("update: couldn't write %s: %s" % (target, exc))
                failed.append({"path": target, "error": str(exc)})
        if not updated:
            f = failed[0]
            raise RuntimeError(
                "Your browser loads InnerCider from %s, which couldn't be updated (%s). "
                "In chrome://extensions remove InnerCider and use Load unpacked on a "
                "folder you can write to, or re-run the installer." % (f["path"], f["error"])
            )
        log("update: now at v%s in %s" % (new_version, "; ".join(updated)))
        return {"version": new_version, "paths": updated, "failed": failed}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _write_private(path, text):
    """Write a file containing credentials with 0600 permissions.

    chmod happens before the content lands so the token is never briefly
    world-readable on a multi-user box.
    """
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(text)


def _import_msal():
    try:
        import msal  # noqa: F401
        return msal
    except ImportError:
        raise RuntimeError(
            "The Python package 'msal' is not installed for the interpreter "
            "running this host. Re-run install_linux.sh, which creates a venv "
            "with msal + requests."
        )


def _import_requests():
    try:
        import requests  # noqa: F401
        return requests
    except ImportError:
        raise RuntimeError(
            "The Python package 'requests' is not installed for the interpreter "
            "running this host. Re-run install_linux.sh, which creates a venv "
            "with msal + requests."
        )


def _load_cache(msal):
    cache = msal.SerializableTokenCache()
    if os.path.exists(CACHE_PATH):
        with open(CACHE_PATH) as fh:
            cache.deserialize(fh.read())
    return cache


def _save_cache(cache):
    if cache.has_state_changed:
        _write_private(CACHE_PATH, cache.serialize())


# ---------------------------------------------------------------- Graph route

def _graph_token(client_id):
    """Return a cached access token, or raise telling the user to sign in.

    Deliberately does NOT start a device flow: the draft click happens on the
    Innergy page where there is nowhere good to show a device code. Sign-in is
    the Options page's job (auth_start / auth_complete below).
    """
    msal = _import_msal()
    cache = _load_cache(msal)
    app = msal.PublicClientApplication(client_id, authority=AUTHORITY, token_cache=cache)

    accounts = app.get_accounts()
    if accounts:
        result = app.acquire_token_silent(SCOPES, account=accounts[0])
        if result and "access_token" in result:
            _save_cache(cache)
            return result["access_token"]

    raise RuntimeError(
        "Not signed in to Microsoft. Open the InnerCider Options page and click "
        "Sign in (one time), then try the draft again."
    )


def recipients_from(msg):
    """The draft's recipients, newest wire format first.

    `toList` is the list the extension sends today. `to` is the single-address
    field it sent before multi-recipient support; it is still populated (with
    the first address) so an older host keeps working, and is read here so a
    newer host keeps working with an older extension. The extension and the
    native host are updated by two separate acts — reloading the unpacked
    extension, and re-running the installer — so either can be the stale one.
    """
    raw = msg.get("toList")
    if not isinstance(raw, list):
        raw = re.split(r"[,;]", msg.get("to") or "")
    out, seen = [], set()
    for addr in raw:
        addr = (addr or "").strip()
        if addr and addr.lower() not in seen:
            seen.add(addr.lower())
            out.append(addr)
    return out


def _graph_draft(subject, body, recipients, attachments, client_id):
    """Create a draft via Microsoft Graph; return the webLink for the extension."""
    requests = _import_requests()
    import base64

    token = _graph_token(client_id)
    hdrs = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}

    draft_body = {
        "subject": subject or "",
        "body": {"contentType": "Text", "content": body or ""},
        "isDraft": True,
    }
    if recipients:
        draft_body["toRecipients"] = [{"emailAddress": {"address": a}} for a in recipients]

    r = requests.post(
        "https://graph.microsoft.com/v1.0/me/messages", headers=hdrs, json=draft_body
    )
    r.raise_for_status()
    draft = r.json()
    draft_id = draft["id"]
    web_link = draft.get("webLink", "")

    INLINE_LIMIT = 3 * 1024 * 1024  # 3 MB — above this Graph wants an upload session
    for path in attachments:
        path = os.path.abspath(path)
        size = os.path.getsize(path)
        name = os.path.basename(path)

        if size <= INLINE_LIMIT:
            with open(path, "rb") as fh:
                content_b64 = base64.b64encode(fh.read()).decode()
            r = requests.post(
                f"https://graph.microsoft.com/v1.0/me/messages/{draft_id}/attachments",
                headers=hdrs,
                json={
                    "@odata.type": "#microsoft.graph.fileAttachment",
                    "name": name,
                    "contentBytes": content_b64,
                },
            )
            r.raise_for_status()
        else:
            r = requests.post(
                f"https://graph.microsoft.com/v1.0/me/messages/{draft_id}"
                "/attachments/createUploadSession",
                headers=hdrs,
                json={
                    "AttachmentItem": {
                        "attachmentType": "file",
                        "name": name,
                        "size": size,
                    }
                },
            )
            r.raise_for_status()
            upload_url = r.json()["uploadUrl"]

            chunk = 4 * 1024 * 1024
            with open(path, "rb") as fh:
                start = 0
                while True:
                    data = fh.read(chunk)
                    if not data:
                        break
                    end = start + len(data) - 1
                    requests.put(
                        upload_url,
                        headers={
                            "Content-Length": str(len(data)),
                            "Content-Range": f"bytes {start}-{end}/{size}",
                        },
                        data=data,
                    ).raise_for_status()
                    start += len(data)

    if not web_link:
        r = requests.get(
            f"https://graph.microsoft.com/v1.0/me/messages/{draft_id}?$select=webLink",
            headers=hdrs,
        )
        if r.ok:
            web_link = r.json().get("webLink", "")

    if web_link:
        return {"message": "Draft created in Outlook on the web.", "openUrl": web_link}
    log("WARNING: no webLink returned for draft")
    return {"message": "Draft created in your Microsoft 365 Drafts folder."}


# ------------------------------------------------------------ xdg-email route

def _mailto_handler():
    """Return the .desktop id handling mailto: links, or "" if none is set."""
    if shutil.which("xdg-mime") is None:
        return ""
    try:
        r = subprocess.run(
            ["xdg-mime", "query", "default", "x-scheme-handler/mailto"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except Exception:
        return ""
    return r.stdout.strip() if r.returncode == 0 else ""


def _xdg_email_draft(subject, body, recipients, attachments):
    """Open a compose window in the desktop mail client via xdg-email.

    Refuses when no mailto: handler is registered. Without one, xdg-email falls
    back to a generic URL open that silently drops --attach — the user would get
    an empty compose window and no warning that the PDF never made it.
    """
    if shutil.which("xdg-email") is None:
        raise RuntimeError(
            "xdg-email not found. Install it (sudo apt install xdg-utils), or "
            "switch to 'Outlook on the web' in the InnerCider Options."
        )
    handler = _mailto_handler()
    if not handler:
        raise RuntimeError(
            "No desktop mail client is registered for mailto: links, so the PDF "
            "attachment would be dropped. Install one (e.g. sudo apt install "
            "thunderbird) or switch to 'Outlook on the web' in the InnerCider "
            "Options."
        )

    cmd = ["xdg-email"]
    if subject:
        cmd += ["--subject", subject]
    if body:
        cmd += ["--body", body]
    for path in attachments:
        cmd += ["--attach", os.path.abspath(path)]
    # xdg-email takes any number of trailing addresses.
    cmd += recipients or []

    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    # Some handlers return immediately, others stay attached to the compose
    # window. Give it a moment to fail loudly; if it's still alive, it launched.
    try:
        _, stderr = proc.communicate(timeout=5)
        if proc.returncode != 0:
            raise RuntimeError(
                f"xdg-email exited {proc.returncode}: "
                f"{(stderr or b'').decode(errors='replace').strip()}"
            )
    except subprocess.TimeoutExpired:
        pass

    name = handler.replace(".desktop", "")
    return {"message": f"Compose window opened in {name} — confirm the PDF attached."}


# --------------------------------------------------------------------- dispatch

def draft_email(attachments, subject, body, recipients, app, client_id=None):
    existing = [p for p in (attachments or []) if p and os.path.exists(p)]
    missing = [p for p in (attachments or []) if p and not os.path.exists(p)]
    for p in missing:
        log(f"WARNING: attachment not found, skipping: {p!r}")
    if not existing:
        raise FileNotFoundError(f"No attachment files found on disk: {attachments!r}")

    app = (app or "outlook_web").lower()

    if app in GRAPH_APPS:
        if not client_id:
            raise ValueError(
                "Azure App Client ID is required for Outlook on the web. Open the "
                "InnerCider Options and paste your Client ID."
            )
        return _graph_draft(subject, body, recipients, existing, client_id)

    if app in XDG_APPS:
        return _xdg_email_draft(subject, body, recipients, existing)

    raise ValueError(
        f"Mail app {app!r} is not available on Linux. Open the InnerCider Options "
        "and pick 'Outlook on the web' or 'Default mail client'."
    )


def _graph_auth_start(client_id):
    """Step 1: start the device flow and return the user code immediately."""
    msal = _import_msal()
    cache = _load_cache(msal)
    app = msal.PublicClientApplication(client_id, authority=AUTHORITY, token_cache=cache)

    # Already signed in? Skip the device flow entirely.
    accounts = app.get_accounts()
    if accounts:
        result = app.acquire_token_silent(SCOPES, account=accounts[0])
        if result and "access_token" in result:
            _save_cache(cache)
            return {"ok": True, "alreadySignedIn": True, "message": "Already signed in."}

    flow = app.initiate_device_flow(scopes=SCOPES)
    if "user_code" not in flow:
        return {"ok": False, "error": f"Device flow init failed: {flow}"}

    # auth_complete runs in a *new* host process (Chrome spawns one per message),
    # so the flow dict has to survive on disk. It carries the device code, so
    # keep it 0600 like the token cache.
    _write_private(PENDING_PATH, json.dumps({"clientId": client_id, "flow": flow}))

    verification_uri = flow.get("verification_uri", "https://microsoft.com/devicelogin")
    log(f"auth_start: user_code={flow['user_code']} url={verification_uri}")

    return {
        "ok": True,
        "pending": True,
        "userCode": flow["user_code"],
        "verificationUri": verification_uri,
        # The extension opens this tab; the host does not touch the browser.
        "openUrl": flow.get("verification_uri_complete") or verification_uri,
    }


def _graph_auth_complete():
    """Step 2: block until the user finishes signing in, then cache the token."""
    msal = _import_msal()

    if not os.path.exists(PENDING_PATH):
        return {"ok": False, "error": "No pending auth session found. Click Sign in again."}

    with open(PENDING_PATH) as fh:
        pending = json.load(fh)

    cache = _load_cache(msal)
    app = msal.PublicClientApplication(
        pending["clientId"], authority=AUTHORITY, token_cache=cache
    )
    result = app.acquire_token_by_device_flow(pending["flow"])  # blocks

    try:
        os.remove(PENDING_PATH)
    except OSError:
        pass

    if "access_token" not in result:
        return {"ok": False, "error": result.get("error_description", str(result))}

    _save_cache(cache)
    log("auth_complete: signed in successfully")
    return {"ok": True, "message": "Signed in successfully."}


def open_path(target):
    """Open a folder/file (or smb:// URL) in the default file manager / app."""
    target = (target or "").strip()
    if not target or "\n" in target or "\r" in target:
        raise ValueError("no valid path provided")
    log("open_path: %r" % target)
    subprocess.Popen(["xdg-open", target], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    try:
        msg = read_message()
        if msg is None:
            return

        action = msg.get("action")
        if action == "ping":
            send_message({"ok": True, "pong": True})
            return
        if action == "open_path":
            try:
                open_path(msg.get("target"))
                send_message({"ok": True})
            except Exception as exc:
                log("ERROR open_path: " + traceback.format_exc())
                send_message({"ok": False, "error": str(exc)})
            return
        if action == "update":
            try:
                result = update_extension(msg.get("branch"))
                send_message({"ok": True, "version": result["version"],
                              "paths": result["paths"], "failed": result["failed"]})
            except Exception as exc:
                log("ERROR update: " + traceback.format_exc())
                send_message({"ok": False, "error": str(exc)})
            return

        if action == "auth_start":
            client_id = (msg.get("clientId") or "").strip()
            if not client_id:
                send_message({"ok": False, "error": "No client ID provided."})
                return
            send_message(_graph_auth_start(client_id))
            return

        if action == "auth_complete":
            send_message(_graph_auth_complete())
            return

        attachments = msg.get("attachments")
        if not attachments:
            attachments = [msg.get("pdfPath")] if msg.get("pdfPath") else []
        recipients = recipients_from(msg)
        log(
            f"received: app={msg.get('app')!r} to={recipients!r} "
            f"subject={msg.get('subject')!r} attachments={attachments!r}"
        )
        extra = draft_email(
            attachments,
            msg.get("subject"),
            msg.get("body"),
            recipients,
            msg.get("app", "outlook_web"),
            client_id=(msg.get("clientId") or "").strip() or None,
        )
        resp = {"ok": True}
        if extra:
            resp.update(extra)
        send_message(resp)
        log("draft created")
    except Exception as exc:
        log("ERROR: " + traceback.format_exc())
        try:
            send_message({"ok": False, "error": str(exc)})
        except Exception:
            pass


if __name__ == "__main__":
    main()
