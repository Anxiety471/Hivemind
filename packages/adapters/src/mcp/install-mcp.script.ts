/**
 * The installer served at `<origin>/install-mcp.sh`. It is POSIX sh and idempotent: it merges one
 * `hivemind-memory` entry into each AI tool's own config, backs up any file it changes, and leaves
 * every other entry alone. The origin is filled in by the server that serves it.
 *
 * Written as a raw template: keep `$NAME` style expansions only, with no `${` or backticks.
 */
const INSTALL_MCP_TEMPLATE = String.raw`#!/bin/sh
# Connects AI tools to the memory of your Hivemind Space.
#   curl -fsSL @@RAKAZO_ORIGIN@@/install-mcp.sh | sh
# Options:
#   --client NAME   only this tool (repeatable): claude codex opencode cursor gemini vscode
#                   windsurf claude-desktop. Default: every tool found on this machine.
#                   vscode writes the Copilot configuration VS Code reads (mcp-config.json).
#   --print         print a generic mcp.json entry and exit
#   --uninstall     remove the entry this script added
#   --name NAME     server name (default hivemind-memory)
# The key is read from HIVEMIND_MEMORY_KEY or a hidden prompt, never from an argument.
set -e

RAKAZO_ORIGIN="@@RAKAZO_ORIGIN@@"
NAME="hivemind-memory"
# compat-shim(after v0.12.0): the first installer named the server rakazo-memory. Each run removes
# that entry, but only where it carries this server's URL, so a re-run leaves one hivemind-memory.
LEGACY_NAME="rakazo-memory"
ACTION=install
PRINT=0
CLIENTS=""
ALL_CLIENTS="claude codex opencode cursor gemini vscode windsurf claude-desktop"
STAMP=$(date +%Y%m%d%H%M%S)
D=$(printf '\044')

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  sed -n '2,12p' "$0" 2>/dev/null || say "Usage: install-mcp.sh [--client NAME] [--print] [--uninstall] [--name NAME]"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --client)
      [ $# -ge 2 ] || die "--client needs a name"
      CLIENTS="$CLIENTS $2"
      shift 2 ;;
    --print) PRINT=1; shift ;;
    --uninstall) ACTION=uninstall; shift ;;
    --name)
      [ $# -ge 2 ] || die "--name needs a value"
      NAME=$2
      shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

case "$NAME" in
  ""|*[!A-Za-z0-9_-]*) die "the server name may use only letters, digits, - and _" ;;
esac
case "$RAKAZO_ORIGIN" in
  https://*|http://*) ;;
  *) die "this script was not served with a valid origin" ;;
esac
case "$RAKAZO_ORIGIN" in
  *[!A-Za-z0-9._:/%-]*) die "this script was not served with a valid origin" ;;
esac
MCP_URL="$RAKAZO_ORIGIN/api/mcp"
# The legacy entry is removed by name, unless the chosen name already is that name.
LEGACY=$LEGACY_NAME
if [ "$NAME" = "$LEGACY_NAME" ]; then LEGACY=""; fi

if [ -n "$CODEX_HOME" ]; then CODEX_DIR=$CODEX_HOME; else CODEX_DIR=$HOME/.codex; fi
if [ -n "$XDG_CONFIG_HOME" ]; then OPENCODE_FILE=$XDG_CONFIG_HOME/opencode/opencode.json; else OPENCODE_FILE=$HOME/.config/opencode/opencode.json; fi
OS=$(uname -s 2>/dev/null || echo unknown)
# VS Code reads the Copilot configuration: $COPILOT_HOME/mcp-config.json, with a top-level
# mcpServers object. The editor-managed profile mcp.json is for the deprecated Local harness.
if [ -n "$COPILOT_HOME" ]; then COPILOT_FILE=$COPILOT_HOME/mcp-config.json; else COPILOT_FILE=$HOME/.copilot/mcp-config.json; fi
if [ "$OS" = Darwin ]; then
  CLAUDE_DESKTOP_DIR=$HOME/Library/Application\ Support/Claude
else
  CLAUDE_DESKTOP_DIR=$HOME/.config/Claude
fi

# Key input: an environment variable, or a hidden prompt on the terminal.
read_key() {
  KEY=$HIVEMIND_MEMORY_KEY
  if [ -z "$KEY" ] && { : </dev/tty; } 2>/dev/null; then
    printf 'Paste the memory key from Rakazo Settings (input hidden): ' >/dev/tty
    trap 'stty echo </dev/tty 2>/dev/null; exit 130' INT
    stty -echo </dev/tty 2>/dev/null || true
    IFS= read -r KEY </dev/tty || KEY=
    stty echo </dev/tty 2>/dev/null || true
    trap - INT
    printf '\n' >/dev/tty
  fi
  KEY=$(printf '%s' "$KEY" | tr -d ' \t\r\n')
  [ -n "$KEY" ] || die "no key given: set HIVEMIND_MEMORY_KEY, or run this in a terminal"
  case "$KEY" in rkm_*) ;; *) die "that is not a memory key; keys start with rkm_" ;; esac
  case "$KEY" in *[!A-Za-z0-9_-]*) die "that is not a memory key" ;; esac
}

# Replaces FILE with NEW when they differ. The old file is kept beside it first.
# Returns 0 when FILE changed, 1 when it already matched.
commit_file() {
  if [ -f "$1" ] && cmp -s "$1" "$2"; then rm -f "$2"; return 1; fi
  mkdir -p "$(dirname "$1")"
  if [ -f "$1" ] && [ ! -f "$1.rakazo-backup-$STAMP" ]; then cp -p "$1" "$1.rakazo-backup-$STAMP"; fi
  chmod 600 "$2"
  mv "$2" "$1"
  return 0
}

# JSON entry edits, with node or python3. Arguments: action, file, object path, entry name, the
# URL an entry must carry to be ours, its value, and the legacy name to drop too (empty for none).
# Exit codes: 0 written, 3 not plain JSON, 4 nothing of ours to remove, 5 a same-named entry that
# is not ours. Anything under a name this script did not write is left alone.
json_edit() {
  action=$1 file=$2 jpath=$3 jname=$4 jurl=$5 jvalue=$6 jlegacy=$7
  out="$file.rakazo-new-$$"
  if have node; then
    set +e
    RM_ACTION=$action RM_FILE=$file RM_OUT=$out RM_PATH=$jpath RM_NAME=$jname RM_URL=$jurl RM_VALUE=$jvalue RM_LEGACY=$jlegacy node - <<'RAKAZO_JS'
var fs = require("fs");
var settings = process.env;
var file = settings.RM_FILE, out = settings.RM_OUT, action = settings.RM_ACTION;
var path = settings.RM_PATH ? settings.RM_PATH.split(".") : [];
var name = settings.RM_NAME, url = settings.RM_URL, legacy = settings.RM_LEGACY;
var value = settings.RM_VALUE ? JSON.parse(settings.RM_VALUE) : null;
function fail(code) { process.exit(code); }
var data = {};
if (fs.existsSync(file)) {
  var text = fs.readFileSync(file, "utf8");
  if (text.trim()) {
    try { data = JSON.parse(text); } catch (error) { fail(3); }
  }
}
if (data === null || typeof data !== "object" || Array.isArray(data)) fail(3);
var node = data, found = true;
for (var i = 0; i < path.length; i++) {
  var key = path[i];
  if (node[key] === undefined || node[key] === null) {
    if (action === "remove") { found = false; break; }
    node[key] = {};
  }
  node = node[key];
  if (typeof node !== "object" || Array.isArray(node)) fail(3);
}
function ours(key) {
  return found && node[key] !== undefined && JSON.stringify(node[key]).indexOf(url) !== -1;
}
if (action === "set") {
  if (node[name] !== undefined && !ours(name)) fail(5);
  node[name] = value;
} else {
  if (!ours(name) && !(legacy && ours(legacy))) fail(4);
  if (ours(name)) delete node[name];
}
if (legacy && legacy !== name && ours(legacy)) delete node[legacy];
fs.writeFileSync(out, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
RAKAZO_JS
    status=$?
    set -e
  elif have python3; then
    set +e
    RM_ACTION=$action RM_FILE=$file RM_OUT=$out RM_PATH=$jpath RM_NAME=$jname RM_URL=$jurl RM_VALUE=$jvalue RM_LEGACY=$jlegacy python3 - <<'RAKAZO_PY'
import json, os, sys
settings = os.environ
file, out, action = settings["RM_FILE"], settings["RM_OUT"], settings["RM_ACTION"]
path = [part for part in settings["RM_PATH"].split(".") if part]
name, url, legacy = settings["RM_NAME"], settings["RM_URL"], settings["RM_LEGACY"]
value = json.loads(settings["RM_VALUE"]) if settings["RM_VALUE"] else None
data = {}
if os.path.exists(file):
    text = open(file, encoding="utf8").read()
    if text.strip():
        try:
            data = json.loads(text)
        except ValueError:
            sys.exit(3)
if not isinstance(data, dict):
    sys.exit(3)
node, found = data, True
for key in path:
    if node.get(key) is None:
        if action == "remove":
            found = False
            break
        node[key] = {}
    node = node[key]
    if not isinstance(node, dict):
        sys.exit(3)
def ours(key):
    return found and key in node and url in json.dumps(node[key])
if action == "set":
    if name in node and not ours(name):
        sys.exit(5)
    node[name] = value
else:
    if not ours(name) and not (legacy and ours(legacy)):
        sys.exit(4)
    if ours(name):
        del node[name]
if legacy and legacy != name and ours(legacy):
    del node[legacy]
with open(out, "w", encoding="utf8") as handle:
    handle.write(json.dumps(data, indent=2) + "\n")
os.chmod(out, 0o600)
RAKAZO_PY
    status=$?
    set -e
  else
    warn "node or python3 is needed to edit $file; add the entry by hand (see --print)"
    return 1
  fi
  case $status in
    0)
      if commit_file "$file" "$out"; then say "  updated $file"; else say "  already set up in $file"; fi ;;
    3)
      rm -f "$out"
      warn "$file is not plain JSON (it may have comments); left unchanged. Add the entry by hand (see --print)"
      return 1 ;;
    4)
      rm -f "$out"
      return 0 ;;
    5)
      rm -f "$out"
      warn "$file already has a $jname entry that this script did not add; left unchanged"
      return 1 ;;
    *)
      rm -f "$out"
      die "could not edit $file" ;;
  esac
}


toml_block_begin="# >>> $NAME (install-mcp.sh) >>>"
toml_block_end="# <<< $NAME (install-mcp.sh) <<<"
legacy_block_begin="# >>> $LEGACY_NAME (install-mcp.sh) >>>"
legacy_block_end="# <<< $LEGACY_NAME (install-mcp.sh) <<<"

codex_edit() {
  file=$CODEX_DIR/config.toml
  if [ -f "$file" ]; then src=$file; else src=/dev/null; fi
  mkdir -p "$CODEX_DIR"
  out="$file.rakazo-new-$$"
  awk -v b="$toml_block_begin" -v e="$toml_block_end" -v lb="$legacy_block_begin" -v le="$legacy_block_end" \
    '$0==b || $0==lb {skip=1; next} $0==e || $0==le {skip=0; next} !skip' "$src" > "$out"
  if [ "$1" = install ]; then
    if grep -q "^\[mcp_servers\.$NAME\]" "$out"; then
      rm -f "$out"
      warn "$file already has an [mcp_servers.$NAME] table this script did not add; left unchanged"
      return 1
    fi
    {
      printf '\n%s\n' "$toml_block_begin"
      printf '[mcp_servers.%s]\n' "$NAME"
      printf 'url = "%s"\n' "$MCP_URL"
      printf 'http_headers = { Authorization = "Bearer %s" }\n' "$KEY"
      printf '%s\n' "$toml_block_end"
    } >> "$out"
  fi
  if commit_file "$file" "$out"; then say "  updated $file"; else say "  already set up in $file"; fi
}

claude_edit() {
  if ! have claude; then warn "the claude command is not on PATH; skipped Claude Code"; return 1; fi
  if [ -n "$LEGACY" ]; then claude mcp remove --scope user "$LEGACY" >/dev/null 2>&1 || true; fi
  if [ "$1" = install ]; then
    claude mcp remove --scope user "$NAME" >/dev/null 2>&1 || true
    claude mcp add --transport http --scope user "$NAME" "$MCP_URL" --header "Authorization: Bearer $KEY" >/dev/null
    say "  added to Claude Code (user scope)"
  else
    claude mcp remove --scope user "$NAME" >/dev/null 2>&1 || true
    say "  removed from Claude Code"
  fi
}

# Each client's own shape for a remote entry with the bearer header.
entry_for() {
  bearer="\"Authorization\":\"Bearer $KEY\""
  case "$1" in
    cursor) printf '{"url":"%s","headers":{%s}}' "$MCP_URL" "$bearer" ;;
    gemini) printf '{"httpUrl":"%s","headers":{%s}}' "$MCP_URL" "$bearer" ;;
    windsurf) printf '{"serverUrl":"%s","headers":{%s}}' "$MCP_URL" "$bearer" ;;
    vscode) printf '{"type":"http","url":"%s","headers":{%s}}' "$MCP_URL" "$bearer" ;;
    opencode) printf '{"type":"remote","url":"%s","headers":{%s}}' "$MCP_URL" "$bearer" ;;
    claude-desktop)
      # mcp-remote takes the header from the environment; no space after the colon, because
      # Claude Desktop on Windows splits arguments that contain one.
      printf '{"command":"npx","args":["-y","mcp-remote","%s","--header","Authorization:%sHIVEMIND_MEMORY_AUTH}"],"env":{"HIVEMIND_MEMORY_AUTH":"Bearer %s"}}' "$MCP_URL" "$D{" "$KEY" ;;
  esac
}

opencode_path() {
  major=$(opencode --version 2>/dev/null | sed -n 's/^[^0-9]*\([0-9][0-9]*\).*/\1/p' | head -n 1)
  if [ -n "$major" ] && [ "$major" -lt 2 ] 2>/dev/null; then printf 'mcp'; else printf 'mcp.servers'; fi
}

client_path() {
  case "$1" in
    cursor) printf '%s' "$HOME/.cursor/mcp.json" ;;
    gemini) printf '%s' "$HOME/.gemini/settings.json" ;;
    vscode) printf '%s' "$COPILOT_FILE" ;;
    opencode) printf '%s' "$OPENCODE_FILE" ;;
    claude-desktop) printf '%s' "$CLAUDE_DESKTOP_DIR/claude_desktop_config.json" ;;
  esac
}

client_present() {
  case "$1" in
    claude) have claude || [ -e "$HOME/.claude.json" ] || [ -d "$HOME/.claude" ] ;;
    codex) have codex || [ -d "$CODEX_DIR" ] ;;
    opencode) have opencode || [ -d "$(dirname "$OPENCODE_FILE")" ] ;;
    cursor) [ -d "$HOME/.cursor" ] ;;
    gemini) have gemini || [ -d "$HOME/.gemini" ] ;;
    vscode) have code || [ -d "$HOME/.copilot" ] || [ -d "$HOME/.config/Code" ] || [ -d "$HOME/Library/Application Support/Code" ] ;;
    windsurf) [ -d "$HOME/.codeium/windsurf" ] || [ -d "$HOME/.codeium/windsurf-next" ] ;;
    claude-desktop) [ -n "$CLAUDE_DESKTOP_DIR" ] && [ -d "$CLAUDE_DESKTOP_DIR" ] ;;
  esac
}

# Applies ACTION (install or uninstall) to one client.
run_client() {
  action=$1 client=$2
  say "$client:"
  case "$client" in
    claude) claude_edit "$action" || true ;;
    codex) codex_edit "$action" || true ;;
    opencode)
      path=$(opencode_path)
      if [ "$action" = install ]; then
        json_edit set "$OPENCODE_FILE" "$path" "$NAME" "$MCP_URL" "$(entry_for opencode)" "$LEGACY" || true
      else
        json_edit remove "$OPENCODE_FILE" "$path" "$NAME" "$MCP_URL" "" "$LEGACY" || true
      fi ;;
    claude-desktop)
      if [ "$action" = install ]; then
        json_edit set "$(client_path "$client")" mcpServers "$NAME" "$MCP_URL" "$(entry_for "$client")" "$LEGACY" || true
      else
        json_edit remove "$(client_path "$client")" mcpServers "$NAME" "$MCP_URL" "" "$LEGACY" || true
      fi ;;
    windsurf)
      # The editor reads one file per channel; each is updated only where that channel is installed.
      for dir in "$HOME/.codeium/windsurf" "$HOME/.codeium/windsurf-next"; do
        [ -d "$dir" ] || continue
        if [ "$action" = install ]; then
          json_edit set "$dir/mcp_config.json" mcpServers "$NAME" "$MCP_URL" "$(entry_for windsurf)" "$LEGACY" || true
        else
          json_edit remove "$dir/mcp_config.json" mcpServers "$NAME" "$MCP_URL" "" "$LEGACY" || true
        fi
      done ;;
    cursor|gemini|vscode)
      file=$(client_path "$client")
      path=mcpServers
      if [ "$action" = install ]; then
        json_edit set "$file" "$path" "$NAME" "$MCP_URL" "$(entry_for "$client")" "$LEGACY" || true
      else
        json_edit remove "$file" "$path" "$NAME" "$MCP_URL" "" "$LEGACY" || true
      fi ;;
    *) die "unknown client: $client (use one of: $ALL_CLIENTS)" ;;
  esac
}

print_block() {
  key=$HIVEMIND_MEMORY_KEY
  [ -n "$key" ] || key=PASTE_KEY_HERE
  cat <<JSON_BLOCK
{
  "mcpServers": {
    "$NAME": {
      "url": "$MCP_URL",
      "headers": {
        "Authorization": "Bearer $key"
      }
    }
  }
}
JSON_BLOCK
}

if [ "$PRINT" = 1 ]; then
  print_block
  exit 0
fi

for client in $CLIENTS; do
  case " $ALL_CLIENTS " in *" $client "*) ;; *) die "unknown client: $client (use one of: $ALL_CLIENTS)" ;; esac
done

targets=$CLIENTS
if [ -z "$targets" ]; then
  for client in $ALL_CLIENTS; do
    if client_present "$client"; then targets="$targets $client"; fi
  done
fi
if [ -z "$(printf '%s' "$targets" | tr -d ' ')" ]; then
  if [ "$ACTION" = uninstall ]; then say "No supported AI tool found; nothing to remove."; exit 0; fi
  die "no supported AI tool found here. Run with --print to get the entry for any other tool"
fi

if [ "$ACTION" = install ]; then
  read_key
  say "Connecting $MCP_URL"
  for client in $targets; do run_client install "$client"; done
  say "Done. Restart the tool, then ask it to list your shared memory notes."
else
  for client in $targets; do run_client uninstall "$client"; done
  say "Done."
fi
`;

/** The installer for one origin, which is where the app is reached. */
export function installMcpScript(origin: string): string {
  return INSTALL_MCP_TEMPLATE.replaceAll("@@RAKAZO_ORIGIN@@", origin);
}
