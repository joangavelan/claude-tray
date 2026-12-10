#!/usr/bin/env bash
# Links the hook script and the GNOME Shell extension from this repo, registers the Claude Code
# hooks and enables the extension. Safe to run again.
set -euo pipefail

repo="$(cd "$(dirname "$0")" && pwd)"
data="${XDG_DATA_HOME:-$HOME/.local/share}/claude-tray"
script="$data/claude-tray.py"
settings="$HOME/.claude/settings.json"

mkdir -p "$data"
ln -sfn "$repo/claude-tray.py" "$script"

[ -f "$settings" ] || echo '{}' > "$settings"
[ -e "$settings.bak-claude-tray" ] || cp "$settings" "$settings.bak-claude-tray"
tmp="$(mktemp)"
# Drops any earlier claude-tray entries before adding the current ones, leaving other hooks alone.
jq --arg h "python3 $script hook" '
  def entry(m; s): {hooks: [{type: "command", command: "\($h) \(s)", timeout: 5}]}
                   + (if m then {matcher: m} else {} end);
  def ours: [
    ["SessionStart", null, "idle"],
    ["UserPromptSubmit", null, "working"],
    ["PreToolUse", "AskUserQuestion|ExitPlanMode", "attention"],
    ["PostToolUse", null, "working"],
    ["Notification", "permission_prompt|elicitation_dialog", "attention"],
    ["Stop", null, "done"],
    ["SessionEnd", null, "end"]
  ];
  .hooks = (.hooks // {})
  | .hooks |= with_entries(.value |= map(select(any(.hooks[]?; .command | test("claude-tray\\.py hook")) | not)))
  | reduce ours[] as [$event, $matcher, $state] (.; .hooks[$event] += [entry($matcher; $state)])
' "$settings" > "$tmp"
mv "$tmp" "$settings"

uuid="claude-tray@joangavelan.github.io"
extensions="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
mkdir -p "$extensions"
ln -sfn "$repo/extension" "$extensions/$uuid"
# On Wayland the shell only discovers new extensions at login; enabling now records the choice.
gnome-extensions enable "$uuid" 2>/dev/null || \
  gsettings set org.gnome.shell enabled-extensions \
    "$(gsettings get org.gnome.shell enabled-extensions | python3 -c "import ast,sys; l=ast.literal_eval(sys.stdin.read().replace('@as ','')); print([*l, '$uuid'] if '$uuid' not in l else l)")"

echo "claude-tray installed. Log out and back in to load the extension, and restart open Claude sessions to pick up the hooks."
