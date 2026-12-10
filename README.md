# claude-tray

A GNOME Shell extension for Claude Code: a pixel mascot with a traffic-light dot in the top bar
for each open session. Click one to jump to the window it runs in.

<img src="docs/screenshot.png" width="460" alt="Three Claude Code sessions in the GNOME top bar, each a pixel mascot with an amber, green or red dot and its project name, with the session menu open below">

| Light | Mascot | Meaning |
|---|---|---|
| red | waves | needs you: a permission prompt, a question, or plan approval |
| amber | walks | working |
| green | stands | finished, waiting for your next message |
| hollow ring | faded | no sessions open |

Each open session gets its own mascot, labelled with its project folder. Left-click a mascot to
bring its terminal or editor window to the front. Right-click lists every session with its
state and how long it has been in that state; click a row to jump to that session. A desktop
notification appears only when a session needs your input.

For a session inside Zed, the click also switches Zed to that session's project, since one Zed
window can hold several projects in its sidebar, and puts the cursor in Zed's terminal panel, so
you can type straight into Claude. That last step needs two bindings in your Zed keymap
(`~/.config/zed/keymap.json`):

```jsonc
{
  "context": "Workspace",
  "bindings": {
    "ctrl-alt-shift-j": "terminal_panel::ToggleFocus",
  },
},
{
  // When a terminal already has focus, a toggle would move focus away, and an unbound key
  // would reach Claude's input as a control sequence.
  "context": "Terminal",
  "bindings": {
    "ctrl-alt-shift-j": "terminal::ScrollToBottom",
  },
},
```

The extension presses that shortcut once Zed is focused. It reaches the terminal panel's visible
tab; if the panel holds several terminals, it doesn't switch between them. Zed and terminals such
as Ptyxis don't let other programs select a tab directly, and in a terminal app the click stops
at the window.

## Requirements

- GNOME Shell 50
- `python3`, `jq`, `notify-send`

## Install

```sh
./install.sh
```

This links the hook script into `~/.local/share/claude-tray/` and the extension into
`~/.local/share/gnome-shell/extensions/`, so edits in this repo apply without reinstalling. It
also adds the hooks to `~/.claude/settings.json` (backed up first to
`settings.json.bak-claude-tray`) and enables the extension.

Log out and back in afterwards: on Wayland, GNOME Shell only loads new or changed extension code
at login. Claude sessions that are already open pick up the hooks after a restart.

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

**The extension reads it.** `extension/extension.js` rereads the state folder every second and
keeps one top-bar button per session, drawing the mascot with Cairo. It drops a session once its
`claude` process has exited, so a closed terminal doesn't leave a mascot behind.

**Clicking finds the window.** On Wayland only GNOME Shell may raise another app's window, which
is why this is an extension rather than a tray app. It walks up from the session's `claude`
process to the window that owns it. When one app owns several windows, as every Zed window
shares one process, it picks the window whose title names the session's folder.

## Customise

In `extension/extension.js`: `COLORS` for the dots, `mascotRects()` for the poses, `FRAMES` for
which poses each state cycles through, and `FRAME_MS` for animation speed. Changes load at your
next login.

## Uninstall

Run `gnome-extensions disable claude-tray@joangavelan.github.io`, remove the
`claude-tray.py hook` entries from `~/.claude/settings.json`, then delete
`~/.local/share/gnome-shell/extensions/claude-tray@joangavelan.github.io` and
`~/.local/share/claude-tray/`.

## License

MIT, see [LICENSE](LICENSE).
