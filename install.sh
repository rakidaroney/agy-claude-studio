#!/usr/bin/env bash
# Claude Studio (agy-claude-studio) one-line installer for macOS & Linux.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/rakidaroney/agy-claude-studio/main/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/rakidaroney/agy-claude-studio/main/install.sh | bash -s -- --status
#   curl -fsSL https://raw.githubusercontent.com/rakidaroney/agy-claude-studio/main/install.sh | bash -s -- --uninstall
set -euo pipefail

REPO="${AGY_CLAUDE_STUDIO_REPO:-rakidaroney/agy-claude-studio}"
PLUGIN_ID="agy-claude-studio"
LEGACY_PLUGIN_ID="agy-claude-style"

PLUGIN_DIR="${AGY_CLAUDE_STUDIO_PLUGIN_DIR:-$HOME/.gemini/config/plugins/$PLUGIN_ID}"
PLUGIN_DATA_DIR="${AGY_CLAUDE_STUDIO_DATA_DIR:-$HOME/.gemini/antigravity/plugin_data/$PLUGIN_ID}"
LEGACY_DATA_DIR="${AGY_CLAUDE_STUDIO_LEGACY_DATA_DIR:-$HOME/.gemini/antigravity/plugin_data/$LEGACY_PLUGIN_ID}"
HOST_CONFIG_PATH="${AGY_CLAUDE_STUDIO_ANTIGRAVITY_CONFIG:-$HOME/.gemini/config/config.json}"
LAUNCH_AGENTS_DIR="${AGY_CLAUDE_STUDIO_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"

MODE="install"
REQUESTED_VERSION=""
LOCAL_ZIP=""
ENABLE_PLUGIN=1
TRY_INJECT=1
PURGE_DATA=0

TMP_DIR=""
cleanup_tmp() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup_tmp EXIT

info() { printf '[Claude Studio] %s\n' "$*"; }
warn() { printf '[Claude Studio] WARNING: %s\n' "$*" >&2; }
fail() { printf '[Claude Studio] ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Claude Studio (agy-claude-studio) installer for macOS & Linux

Usage:
  install.sh [options]

Options:
  --version <ver>   Install a specific release version (e.g. 2.3.1 or v2.3.1)
  --zip <path>      Install offline from a local Claude-Studio-v*-plugin.zip archive
  --dir <path>      Override target plugin directory (default: ~/.gemini/config/plugins/agy-claude-studio)
  --status          Show current installation status without modifying files
  --uninstall       Disable plugin and remove installed plugin files (preserves personal data by default)
  --purge-data      With --uninstall, also delete ~/.gemini/antigravity/plugin_data/agy-claude-studio
  --no-enable       Do not modify ~/.gemini/config/config.json
  --no-inject       Skip optional post-install hot-refresh against running Antigravity CDP
  -h, --help        Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version|-v)
      [ $# -ge 2 ] || fail "Missing argument for $1"
      REQUESTED_VERSION="$2"
      shift 2
      ;;
    --zip)
      [ $# -ge 2 ] || fail "Missing argument for $1"
      LOCAL_ZIP="$2"
      shift 2
      ;;
    --dir)
      [ $# -ge 2 ] || fail "Missing argument for $1"
      PLUGIN_DIR="$2"
      shift 2
      ;;
    --status)
      MODE="status"
      shift
      ;;
    --uninstall)
      MODE="uninstall"
      shift
      ;;
    --purge-data)
      PURGE_DATA=1
      shift
      ;;
    --no-enable)
      ENABLE_PLUGIN=0
      shift
      ;;
    --no-inject)
      TRY_INJECT=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown option: $1 (use --help for usage)"
      ;;
  esac
done

normalize_version() {
  local raw="${1#v}"
  raw="${raw#V}"
  printf '%s' "$raw"
}

validate_version() {
  local ver="$1"
  if [[ ! "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z._-]+)?$ ]]; then
    fail "Invalid version format: '$ver'"
  fi
}

download_to() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 120 -o "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --tries=2 --timeout=30 -O "$dest" "$url"
  else
    fail "Neither curl nor wget is available. Please install curl or use --zip <local-plugin.zip>."
  fi
}

has_working_python3() {
  local py
  py="$(command -v python3 2>/dev/null || true)"
  [ -n "$py" ] || return 1
  # Avoid triggering macOS Xcode Command Line Tools GUI prompt on /usr/bin/python3 stub
  if [ "$(uname -s)" = "Darwin" ] && [ "$py" = "/usr/bin/python3" ]; then
    xcode-select -p >/dev/null 2>&1 || return 1
  fi
  "$py" -c 'import json, zipfile' >/dev/null 2>&1
}

resolve_latest_version() {
  local tag=""
  # Prefer GitHub web redirect (avoids unauthenticated REST API rate limits)
  if command -v curl >/dev/null 2>&1; then
    local effective_url
    effective_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' --connect-timeout 15 --max-time 30 "https://github.com/$REPO/releases/latest" 2>/dev/null || true)"
    if [[ "$effective_url" == */releases/tag/* ]]; then
      tag="${effective_url##*/releases/tag/}"
      tag="${tag%%\?*}"
    fi
  fi

  if [ -z "$tag" ]; then
    local api_json="$TMP_DIR/latest.json"
    if download_to "https://api.github.com/repos/$REPO/releases/latest" "$api_json" 2>/dev/null; then
      if command -v node >/dev/null 2>&1; then
        tag="$(node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(d.tag_name||""));' "$api_json" 2>/dev/null || true)"
      elif has_working_python3; then
        tag="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1],encoding="utf-8")); print(d.get("tag_name",""),end="")' "$api_json" 2>/dev/null || true)"
      else
        tag="$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$api_json" | head -n 1 || true)"
      fi
    fi
  fi

  tag="$(normalize_version "$tag")"
  [ -n "$tag" ] || fail "Unable to resolve latest release version for $REPO. Pass --version <ver> or --zip <file>."
  validate_version "$tag"
  printf '%s' "$tag"
}

compute_sha256() {
  local file="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print tolower($1)}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print tolower($1)}'
  else
    printf ''
  fi
}

verify_zip_checksum() {
  local zip_path="$1"
  local zip_name="$2"
  local sums_url="$3"
  local sums_file="$TMP_DIR/SHA256SUMS.txt"

  if ! download_to "$sums_url" "$sums_file" 2>/dev/null; then
    warn "Could not download SHA256SUMS.txt; skipping checksum verification."
    return 0
  fi

  local expected
  expected="$(awk -v name="$zip_name" '$2 == name || $2 == ("*" name) { print tolower($1); exit }' "$sums_file")"
  if [ -z "$expected" ]; then
    warn "No checksum entry for $zip_name in SHA256SUMS.txt; skipping verification."
    return 0
  fi

  local actual
  actual="$(compute_sha256 "$zip_path")"
  if [ -z "$actual" ]; then
    warn "Neither shasum nor sha256sum found; skipping checksum verification."
    return 0
  fi

  if [ "$actual" != "$expected" ]; then
    fail "SHA-256 mismatch for $zip_name (expected $expected, got $actual)."
  fi
  info "SHA-256 verified ($zip_name)."
}

read_installed_version() {
  local pj="$PLUGIN_DIR/plugin.json"
  if [ ! -f "$pj" ]; then
    printf ''
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node -e 'const fs=require("fs");try{const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(d.version||""));}catch{}' "$pj"
  elif has_working_python3; then
    python3 -c 'import json,sys
try:
  print(json.load(open(sys.argv[1],encoding="utf-8")).get("version",""),end="")
except Exception:
  pass' "$pj"
  else
    sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$pj" | head -n 1 || true
  fi
}

read_host_enabled_state() {
  if [ ! -f "$HOST_CONFIG_PATH" ]; then
    printf 'not-configured'
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node -e '
const fs=require("fs");
try {
  const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
  const v=d && d.plugins && d.plugins["agy-claude-studio"] && d.plugins["agy-claude-studio"].enabled;
  process.stdout.write(v === true ? "enabled" : v === false ? "disabled" : "not-configured");
} catch { process.stdout.write("unreadable"); }
' "$HOST_CONFIG_PATH"
  elif has_working_python3; then
    python3 -c '
import json,sys
try:
  d=json.load(open(sys.argv[1],encoding="utf-8"))
  v=(d.get("plugins") or {}).get("agy-claude-studio",{}).get("enabled")
  print("enabled" if v is True else "disabled" if v is False else "not-configured",end="")
except Exception:
  print("unreadable",end="")
' "$HOST_CONFIG_PATH"
  else
    printf 'unknown'
  fi
}

update_host_plugin_config() {
  local enabled="$1"
  local disable_legacy="$2"

  if [ "$ENABLE_PLUGIN" -ne 1 ] && [ "$enabled" = "true" ]; then
    info "Skipped host config update (--no-enable)."
    return 0
  fi

  if [ "$enabled" = "false" ] && [ ! -f "$HOST_CONFIG_PATH" ]; then
    return 0
  fi

  mkdir -p "$(dirname "$HOST_CONFIG_PATH")"

  if command -v node >/dev/null 2>&1; then
    node -e '
const fs = require("fs");
const path = require("path");
const cfgPath = process.argv[1];
const enabled = process.argv[2] === "true";
const disableLegacy = process.argv[3] === "true";
let root = {};
if (fs.existsSync(cfgPath)) {
  const raw = fs.readFileSync(cfgPath, "utf8").trim();
  if (raw) root = JSON.parse(raw);
}
if (!root || typeof root !== "object" || Array.isArray(root)) root = {};
if (!root.plugins || typeof root.plugins !== "object" || Array.isArray(root.plugins)) {
  if (!enabled) process.exit(0);
  root.plugins = {};
}
if (!root.plugins["agy-claude-studio"] || typeof root.plugins["agy-claude-studio"] !== "object") {
  root.plugins["agy-claude-studio"] = {};
}
root.plugins["agy-claude-studio"].enabled = enabled;
if (disableLegacy && root.plugins["agy-claude-style"] && typeof root.plugins["agy-claude-style"] === "object") {
  root.plugins["agy-claude-style"].enabled = false;
}
const tmp = `${cfgPath}.tmp.${process.pid}`;
fs.writeFileSync(tmp, JSON.stringify(root, null, 2) + "\n", "utf8");
fs.renameSync(tmp, cfgPath);
' "$HOST_CONFIG_PATH" "$enabled" "$disable_legacy"
  elif has_working_python3; then
    python3 -c '
import json, os, sys
cfg_path = sys.argv[1]
enabled = sys.argv[2] == "true"
disable_legacy = sys.argv[3] == "true"
root = {}
if os.path.exists(cfg_path):
  with open(cfg_path, "r", encoding="utf-8") as f:
    raw = f.read().strip()
    if raw:
      root = json.loads(raw)
if not isinstance(root, dict):
  root = {}
plugins = root.get("plugins")
if not isinstance(plugins, dict):
  if not enabled:
    sys.exit(0)
  plugins = {}
  root["plugins"] = plugins
studio = plugins.get("agy-claude-studio")
if not isinstance(studio, dict):
  studio = {}
  plugins["agy-claude-studio"] = studio
studio["enabled"] = enabled
if disable_legacy and isinstance(plugins.get("agy-claude-style"), dict):
  plugins["agy-claude-style"]["enabled"] = False
tmp = f"{cfg_path}.tmp.{os.getpid()}"
with open(tmp, "w", encoding="utf-8") as f:
  json.dump(root, f, indent=2, ensure_ascii=False)
  f.write("\n")
os.replace(tmp, cfg_path)
' "$HOST_CONFIG_PATH" "$enabled" "$disable_legacy"
  else
    warn "Neither node nor python3 found; please enable 'agy-claude-studio' manually in Antigravity Customizations -> Plugins."
    return 0
  fi

  if [ "$enabled" = "true" ]; then
    info "Enabled native plugin in $HOST_CONFIG_PATH."
  else
    info "Disabled native plugin in $HOST_CONFIG_PATH."
  fi
}

cleanup_legacy_launch_agents() {
  local plist
  for plist in \
    "$LAUNCH_AGENTS_DIR/com.agy.claude-style.plist" \
    "$LAUNCH_AGENTS_DIR/com.agy.claude-studio.plist"; do
    if [ -f "$plist" ]; then
      if [ "$(uname -s)" = "Darwin" ] && command -v launchctl >/dev/null 2>&1; then
        launchctl unload "$plist" >/dev/null 2>&1 || true
      fi
      rm -f "$plist"
      info "Removed legacy macOS LaunchAgent: $plist"
    fi
  done
}

extract_zip_safely() {
  local zip_path="$1"
  local dest_dir="$2"
  mkdir -p "$dest_dir"

  if command -v unzip >/dev/null 2>&1; then
    local entry mode_line
    while IFS= read -r entry; do
      [ -n "$entry" ] || continue
      case "$entry" in
        /*|*\\*|..|../*|*/..|*/../*)
          fail "Unsafe archive entry path: $entry"
          ;;
      esac
    done < <(unzip -Z1 "$zip_path")
    while IFS= read -r mode_line; do
      case "$mode_line" in
        l*)
          fail "Symlink entry rejected in archive: $mode_line"
          ;;
      esac
    done < <(unzip -Z -s "$zip_path" 2>/dev/null || true)
    unzip -q -o "$zip_path" -d "$dest_dir"
  elif has_working_python3; then
    python3 -c '
import os, sys, zipfile
zip_path, dest_dir = sys.argv[1], os.path.realpath(sys.argv[2])
with zipfile.ZipFile(zip_path, "r") as zf:
  for info in zf.infolist():
    name = info.filename.replace("\\", "/")
    if not name or name.endswith("/"):
      continue
    if name.startswith("/") or ".." in name.split("/"):
      raise RuntimeError(f"Unsafe archive entry path: {name}")
    # Reject symlinks in zip external_attr
    if ((info.external_attr >> 16) & 0o170000) == 0o120000:
      raise RuntimeError(f"Symlink entry rejected: {name}")
    target = os.path.realpath(os.path.join(dest_dir, name))
    if not (target == dest_dir or target.startswith(dest_dir + os.sep)):
      raise RuntimeError(f"Archive path escapes target directory: {name}")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with zf.open(info, "r") as src, open(target, "wb") as dst:
      while True:
        chunk = src.read(65536)
        if not chunk:
          break
        dst.write(chunk)
' "$zip_path" "$dest_dir"
  else
    fail "Neither unzip nor working python3 is available to extract $zip_path."
  fi
}

cmd_status() {
  local ver
  ver="$(read_installed_version)"
  local host_state
  host_state="$(read_host_enabled_state)"
  info "Plugin dir   : $PLUGIN_DIR"
  if [ -n "$ver" ]; then
    info "Installed    : yes (v$ver)"
  elif [ -d "$PLUGIN_DIR" ]; then
    info "Installed    : partial (missing or unreadable plugin.json)"
  else
    info "Installed    : no"
  fi
  info "Host config  : $HOST_CONFIG_PATH ($host_state)"
  if [ -d "$PLUGIN_DATA_DIR" ]; then
    info "Personal data: $PLUGIN_DATA_DIR (present)"
  else
    info "Personal data: $PLUGIN_DATA_DIR (not created yet)"
  fi
  local legacy_found=0
  for plist in \
    "$LAUNCH_AGENTS_DIR/com.agy.claude-style.plist" \
    "$LAUNCH_AGENTS_DIR/com.agy.claude-studio.plist"; do
    if [ -f "$plist" ]; then
      info "Legacy agent : $plist"
      legacy_found=1
    fi
  done
  if [ "$legacy_found" -eq 0 ]; then
    info "Legacy agent : none"
  fi
}

cmd_uninstall() {
  if [ "$TRY_INJECT" -eq 1 ] && [ -f "$PLUGIN_DIR/src/remove.js" ] && command -v node >/dev/null 2>&1; then
    node "$PLUGIN_DIR/src/remove.js" >/dev/null 2>&1 || true
  fi

  update_host_plugin_config "false" "false"
  cleanup_legacy_launch_agents

  if [ -d "$PLUGIN_DIR" ]; then
    rm -rf "$PLUGIN_DIR"
    info "Removed plugin directory: $PLUGIN_DIR"
  else
    info "Plugin directory not found: $PLUGIN_DIR"
  fi

  if [ "$PURGE_DATA" -eq 1 ]; then
    if [ -d "$PLUGIN_DATA_DIR" ]; then
      rm -rf "$PLUGIN_DATA_DIR"
      info "Purged personal data directory: $PLUGIN_DATA_DIR"
    fi
  else
    info "Personal data preserved at: $PLUGIN_DATA_DIR (pass --purge-data to remove)"
  fi

  info "Uninstall complete."
}

cmd_install() {
  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agy-claude-studio-install.XXXXXX")"

  local zip_path=""
  if [ -n "$LOCAL_ZIP" ]; then
    [ -f "$LOCAL_ZIP" ] || fail "Local archive not found: $LOCAL_ZIP"
    zip_path="$LOCAL_ZIP"
    info "Installing from local archive: $zip_path"
  else
    local ver
    if [ -n "$REQUESTED_VERSION" ]; then
      ver="$(normalize_version "$REQUESTED_VERSION")"
      validate_version "$ver"
    else
      info "Resolving latest release for $REPO..."
      ver="$(resolve_latest_version)"
    fi
    local zip_name="Claude-Studio-v${ver}-plugin.zip"
    local base_url="https://github.com/$REPO/releases/download/v${ver}"
    zip_path="$TMP_DIR/$zip_name"
    info "Downloading $zip_name..."
    download_to "$base_url/$zip_name" "$zip_path"
    verify_zip_checksum "$zip_path" "$zip_name" "$base_url/SHA256SUMS.txt"
  fi

  local extract_dir="$TMP_DIR/extracted"
  extract_zip_safely "$zip_path" "$extract_dir"

  local staged_dir=""
  if [ -f "$extract_dir/$PLUGIN_ID/plugin.json" ]; then
    staged_dir="$extract_dir/$PLUGIN_ID"
  elif [ -f "$extract_dir/plugin.json" ]; then
    staged_dir="$extract_dir"
  else
    fail "Invalid Claude Studio archive: plugin.json not found."
  fi

  [ -f "$staged_dir/src/cdp.js" ] || fail "Invalid Claude Studio archive: src/cdp.js not found."

  # Preserve existing user custom scripts under scripts/ops/
  if [ -d "$PLUGIN_DIR/scripts/ops" ]; then
    mkdir -p "$staged_dir/scripts/ops"
    local item base
    for item in "$PLUGIN_DIR/scripts/ops"/*; do
      [ -e "$item" ] || continue
      base="$(basename "$item")"
      cp -R "$item" "$staged_dir/scripts/ops/$base"
    done
    info "Preserved existing scripts/ops/ user scripts."
  fi

  # Atomic swap with rollback protection
  mkdir -p "$(dirname "$PLUGIN_DIR")"
  local backup_dir=""
  if [ -d "$PLUGIN_DIR" ]; then
    backup_dir="${PLUGIN_DIR}.bak.$$"
    rm -rf "$backup_dir"
    mv "$PLUGIN_DIR" "$backup_dir"
  fi

  if ! mv "$staged_dir" "$PLUGIN_DIR"; then
    rm -rf "$PLUGIN_DIR" || true
    if [ -n "$backup_dir" ] && [ -d "$backup_dir" ]; then
      mv "$backup_dir" "$PLUGIN_DIR" || true
    fi
    fail "Failed to deploy plugin into $PLUGIN_DIR (rolled back previous install)."
  fi

  if [ -n "$backup_dir" ] && [ -d "$backup_dir" ]; then
    rm -rf "$backup_dir"
  fi

  # Preserve personal plugin_data and migrate legacy config if needed
  mkdir -p "$PLUGIN_DATA_DIR"
  if [ ! -f "$PLUGIN_DATA_DIR/config.json" ]; then
    if [ -f "$LEGACY_DATA_DIR/config.json" ]; then
      cp "$LEGACY_DATA_DIR/config.json" "$PLUGIN_DATA_DIR/config.json"
      info "Migrated legacy config from $LEGACY_DATA_DIR/config.json."
    elif [ -f "$PLUGIN_DIR/config.example.json" ]; then
      cp "$PLUGIN_DIR/config.example.json" "$PLUGIN_DATA_DIR/config.json"
    fi
  fi

  cleanup_legacy_launch_agents
  update_host_plugin_config "true" "true"

  local installed_ver
  installed_ver="$(read_installed_version)"
  info "Installed Claude Studio${installed_ver:+ v$installed_ver} -> $PLUGIN_DIR"

  # Optional non-blocking hot-refresh if Node >= 22 is available and Antigravity already has CDP open
  if [ "$TRY_INJECT" -eq 1 ] && [ -f "$PLUGIN_DIR/src/inject.js" ] && command -v node >/dev/null 2>&1; then
    local node_major
    node_major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || printf '0')"
    if [ "${node_major:-0}" -ge 22 ]; then
      if node "$PLUGIN_DIR/src/inject.js" >/dev/null 2>&1; then
        info "Hot-refreshed running Antigravity window(s)."
      fi
    fi
  fi

  cat <<EOF

Next steps:
  1. Launch (or restart) Antigravity with local CDP debugging enabled:
EOF
  if [ "$(uname -s)" = "Darwin" ]; then
    cat <<'EOF'
       open -a "Antigravity" --args --remote-debugging-port=0
EOF
  else
    cat <<'EOF'
       antigravity --remote-debugging-port=0
EOF
  fi
  cat <<'EOF'
  2. Confirm "Claude Studio" is enabled in Antigravity: Customizations -> Plugins.
  3. Future updates can be applied in-place from the right-side Claude Studio top bar.
EOF
}

case "$MODE" in
  status)    cmd_status ;;
  uninstall) cmd_uninstall ;;
  install)   cmd_install ;;
esac
