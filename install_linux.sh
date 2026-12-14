#!/usr/bin/env bash
#
# Installs the InnerCider native messaging host on Linux, including
# Raspberry Pi OS (ARM). Safe to re-run.
#
# Usage:  ./install_linux.sh
#
set -euo pipefail

HOST_NAME="com.innergy.mailer"
EXTENSION_ID="akplcachdkpchhcacbbbnkgbfnfgifbn"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NATIVE_DIR="$SCRIPT_DIR/native-host"

# No TCC-style restriction on Linux, but keep the host out of the repo anyway so
# a `git pull` or a moved checkout can't break an install.
INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/InnerCider"
HOST_PY="$INSTALL_DIR/innergy_mailer_host_linux.py"
WRAPPER="$INSTALL_DIR/run-host.sh"
VENV_DIR="$INSTALL_DIR/venv"

# 1. Resolve an absolute python3. The browser launches the host with a minimal
#    PATH, so `env python3` cannot be relied on.
SYS_PYTHON="$(command -v python3 || true)"
if [[ -z "$SYS_PYTHON" ]]; then
  echo "ERROR: python3 not found on PATH. Install it:  sudo apt install python3" >&2
  exit 1
fi
SYS_PYTHON="$(cd "$(dirname "$SYS_PYTHON")" && pwd)/$(basename "$SYS_PYTHON")"
echo "Using python3: $SYS_PYTHON"

mkdir -p "$INSTALL_DIR"
cp "$NATIVE_DIR/innergy_mailer_host_linux.py" "$HOST_PY"
chmod +x "$HOST_PY"

# 2. Build a venv for msal + requests. Debian/Raspberry Pi OS (Bookworm and
#    newer) mark the system Python as externally-managed (PEP 668), so
#    `pip install --user msal` fails outright — a venv is the supported route.
#    Only the "Outlook on the web" (Graph) path needs these; the host imports
#    them lazily, so a failure here still leaves the "Default mail client" path
#    working. Don't abort the install over it — but say so loudly at the end,
#    and leave the host able to finish the job itself on first sign-in.
#
#    --system-site-packages: lets a distro-packaged python3-cryptography satisfy
#    msal's dependency, so 32-bit Raspberry Pi OS doesn't try (and fail) to
#    compile it from source with Rust.
PYTHON_BIN="$SYS_PYTHON"

venv_works() { "$SYS_PYTHON" -c "import venv, ensurepip" >/dev/null 2>&1; }

if ! venv_works && command -v apt-get >/dev/null 2>&1; then
  # Debian ships venv's pip bootstrap in a separate package. Offer to fetch it
  # rather than silently skipping (which is what left sign-in broken before).
  PYVER="$("$SYS_PYTHON" -c 'import sys; print("%d.%d" % sys.version_info[:2])')"
  echo "python3-venv is missing; installing it (sudo may ask for your password)..."
  if [[ -e /dev/tty ]]; then
    sudo apt-get install -y python3-venv "python${PYVER}-venv" </dev/tty || \
      sudo apt-get install -y python3-venv </dev/tty || true
  fi
fi

DEPS_OK=0
if ! venv_works; then
  echo "WARNING: python3-venv is missing, skipping the Graph dependencies." >&2
  echo "         Install it and re-run:  sudo apt install python3-venv" >&2
else
  # A venv left half-built by an earlier failed run (no bin/pip) makes
  # `python -m venv` a no-op, so start clean if it's broken.
  if [[ -d "$VENV_DIR" && ! -x "$VENV_DIR/bin/pip" ]]; then
    rm -rf "$VENV_DIR"
  fi
  echo "Creating venv -> $VENV_DIR"
  if "$SYS_PYTHON" -m venv --system-site-packages "$VENV_DIR"; then
    # The venv is the host's interpreter from here on, even if pip fails below:
    # the host can retry the install into it on first sign-in.
    PYTHON_BIN="$VENV_DIR/bin/python3"
    "$VENV_DIR/bin/python3" -m pip install --quiet --disable-pip-version-check --upgrade pip >/dev/null 2>&1 || true
    if "$VENV_DIR/bin/python3" -m pip install --quiet --disable-pip-version-check --upgrade msal requests; then
      echo "Installed msal + requests into the venv"
    else
      echo "WARNING: could not install msal/requests into the venv." >&2
    fi
  else
    echo "WARNING: could not create the venv at $VENV_DIR." >&2
    rm -rf "$VENV_DIR"
  fi
fi

# Verify with the interpreter the browser will actually run.
if "$PYTHON_BIN" -c "import msal, requests" >/dev/null 2>&1; then
  DEPS_OK=1
fi

# 3. Wrapper that invokes the host with that absolute interpreter.
cat > "$WRAPPER" <<EOF
#!/bin/bash
exec "$PYTHON_BIN" "$HOST_PY"
EOF
chmod +x "$WRAPPER"
echo "Installed host -> $INSTALL_DIR"

# 3b. Copy the extension next to the host so it lives in a stable folder the
#     in-app updater can overwrite (a copy loaded straight from the download
#     breaks when that folder is cleaned out). Load unpacked from here.
EXT_DIR="$INSTALL_DIR/extension"
rm -rf "$EXT_DIR"
cp -R "$SCRIPT_DIR/extension" "$EXT_DIR"
echo "Installed extension -> $EXT_DIR"

# 4. Write the native-messaging manifest for every Chromium-family browser.
read -r -d '' MANIFEST <<EOF || true
{
  "name": "$HOST_NAME",
  "description": "Innergy PO -> Mail native messaging host",
  "path": "$WRAPPER",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXTENSION_ID/"
  ]
}
EOF

CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"

# Chromium is the default browser on Raspberry Pi OS, and this script often runs
# before it has ever been launched — create its directory unconditionally rather
# than skipping the one target that matters most.
ALWAYS_DIRS=(
  "$CONFIG_HOME/chromium/NativeMessagingHosts"
)

# The rest only get a manifest if their profile root already exists.
OPTIONAL_DIRS=(
  "$CONFIG_HOME/google-chrome/NativeMessagingHosts"
  "$CONFIG_HOME/google-chrome-beta/NativeMessagingHosts"
  "$CONFIG_HOME/google-chrome-unstable/NativeMessagingHosts"
  "$CONFIG_HOME/microsoft-edge/NativeMessagingHosts"
  "$CONFIG_HOME/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  "$CONFIG_HOME/vivaldi/NativeMessagingHosts"
  # Snap and Flatpak Chromium keep their own confined config trees.
  "$HOME/snap/chromium/current/.config/chromium/NativeMessagingHosts"
  "$HOME/.var/app/org.chromium.Chromium/config/chromium/NativeMessagingHosts"
)

install_manifest() {
  mkdir -p "$1"
  printf '%s\n' "$MANIFEST" > "$1/$HOST_NAME.json"
  echo "Installed host manifest -> $1/$HOST_NAME.json"
}

for dir in "${ALWAYS_DIRS[@]}"; do
  install_manifest "$dir"
done

for dir in "${OPTIONAL_DIRS[@]}"; do
  if [[ -d "$(dirname "$dir")" ]]; then
    install_manifest "$dir"
  fi
done

# A confined (Snap/Flatpak) Chromium cannot execute a host under ~/.local/share.
if [[ -d "$HOME/snap/chromium" || -d "$HOME/.var/app/org.chromium.Chromium" ]]; then
  echo
  echo "NOTE: A Snap or Flatpak Chromium was detected. Those sandboxes usually" >&2
  echo "      block launching a native host from outside the sandbox, so the" >&2
  echo "      draft-email feature may not work there. The apt/deb Chromium" >&2
  echo "      (default on Raspberry Pi OS) has no such restriction." >&2
fi

if [[ "$DEPS_OK" != 1 ]]; then
  echo
  echo "==================================================================" >&2
  echo " WARNING: msal + requests are NOT installed for $PYTHON_BIN" >&2
  echo " 'Outlook on the web' sign-in will try to install them itself the" >&2
  echo " first time you click Sign in. If that fails too, run:" >&2
  echo "     sudo apt install python3-venv python3-pip" >&2
  echo " and then run this installer again." >&2
  echo "==================================================================" >&2
fi

echo
echo "Done. Next steps:"
echo "  1. Open chromium://extensions (or chrome://extensions)."
echo "  2. Enable 'Developer mode'."
echo "  3. 'Load unpacked' and select:  $EXT_DIR"
echo "  4. Confirm the extension ID is: $EXTENSION_ID"
echo "  5. Open the extension's Options page, pick a mail app under 'Linux'."
echo "     'Outlook on the web' also needs an Azure Client ID + one-time Sign in."
echo "  6. Open an Innergy PO page; click 'Draft Email w/ PDF'."
