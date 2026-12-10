# claude-tray

A GNOME top-bar indicator for Claude Code sessions: a pixel mascot with a traffic-light dot
for each open session.

| Light | Mascot | Meaning |
|---|---|---|
| 🔴 red | waves | needs you: a permission prompt, a question, or plan approval |
| 🟡 amber | walks | working |
| 🟢 green | stands | finished, waiting for your next message |
| hollow ring | faded | no sessions open |

With one session open the top bar shows only the mascot and dot. With several, each session
gets its own mascot, labelled with its project folder. Clicking any of them lists every session
with its state and how long it has been in that state. A desktop notification appears only when
a session needs your input.

## Requirements

- GNOME with the AppIndicator extension enabled (`ubuntu-appindicators@ubuntu.com` ships with Ubuntu)
- `python3` with the AyatanaAppIndicator3 GObject bindings (`gir1.2-ayatanaappindicator3-0.1`)
- `jq`, `notify-send`

## Install

```sh
./install.sh
```

This links `claude-tray.py` into `~/.local/share/claude-tray/`, so edits in this repo apply
without reinstalling. It also adds the hooks to `~/.claude/settings.json` (backed up first to
`settings.json.bak-claude-tray`), registers autostart, and starts the tray. Claude sessions
that are already open pick up the hooks after a restart.

## How it works

**Hooks write state.** Claude Code runs `claude-tray.py hook <state>` on session events:

| Event | State |
|---|---|
| `SessionStart` | idle |
| `UserPromptSubmit`, `PostToolUse` | working |
| `Notification` (permission prompt / elicitation), `PreToolUse` for AskUserQuestion / ExitPlanMode | attention |
| `Stop` | done |
| `SessionEnd` | the session's file is removed |

Each call writes `~/.cache/claude-tray/<session-id>.json` with the state, project, the `claude`
process ID and a timestamp.

**The tray reads it.** `claude-tray.py` with no arguments runs an AyatanaAppIndicator per
session. It rereads the state folder every second, and drops a session once its `claude`
process has exited, so a closed terminal doesn't leave a mascot behind. Icons are SVGs
generated at startup into `~/.local/share/claude-tray/icons/`. They are 35×16 because the
AppIndicator extension draws icons at least 1.5:1 wide at native size instead of squeezing
them into a square.

## Customise

In `claude-tray.py`: `COLORS` for the dots, `mascot_rects()` for the poses, `FRAMES` for which
poses each state cycles through, and the `450` ms timer for animation speed.

## Uninstall

Remove the `claude-tray.py hook` entries from `~/.claude/settings.json`, then delete
`~/.config/autostart/claude-tray.desktop` and `~/.local/share/claude-tray/`, and choose
**Quit** from the tray menu.

## License

MIT, see [LICENSE](LICENSE).
