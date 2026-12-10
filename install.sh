#!/usr/bin/env bash
# Links the script into ~/.local/share, registers the Claude Code hooks, enables autostart,
# and (re)starts the tray. Safe to run again.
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

mkdir -p "$HOME/.config/autostart"
cat > "$HOME/.config/autostart/claude-tray.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Claude Tray
Comment=Traffic-light indicator for Claude Code sessions
Exec=python3 $script
X-GNOME-Autostart-enabled=true
NoDisplay=true
EOF

pkill -f "python3 .*claude-tray.py$" || true
setsid -f python3 "$script" >/dev/null 2>&1
echo "claude-tray installed and running. Restart open Claude sessions to pick up the hooks."
