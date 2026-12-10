#!/usr/bin/env python3
"""Claude Code hook for claude-tray: records each session's state for the GNOME extension.

  claude-tray.py hook STATE   STATE is idle, working, attention, done or end; reads the hook JSON on stdin
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

STATE_DIR = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "claude-tray"
ICON = Path(__file__).resolve().parent / "notification-icon.svg"


def find_claude_pid():
    # The hook runs in a shell spawned by Claude; walk up to the `claude` process. The extension
    # uses it to drop sessions whose terminal closed without SessionEnd firing, and to find the
    # session's window.
    pid = os.getppid()
    while pid > 1:
        try:
            if Path(f"/proc/{pid}/comm").read_text().strip() == "claude":
                return pid
            pid = int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            return None
    return None


def notify(title, body):
    subprocess.Popen(
        ["notify-send", "-a", "Claude Code", "-i", str(ICON), title, body],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def hook(state):
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return
    session = event.get("session_id")
    if not session:
        return
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    path = STATE_DIR / f"{session}.json"

    if state == "end":
        path.unlink(missing_ok=True)
        return

    # The event's cwd follows the session's shell into subfolders; CLAUDE_PROJECT_DIR stays
    # at the folder the session was started in, which is what the label should name.
    cwd = os.environ.get("CLAUDE_PROJECT_DIR") or event.get("cwd") or os.getcwd()
    project = Path(cwd).name
    previous = None
    if path.exists():
        try:
            previous = json.loads(path.read_text()).get("state")
        except ValueError:
            pass

    record = {"state": state, "project": project, "cwd": cwd, "pid": find_claude_pid(), "since": time.time()}
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(record))
    tmp.replace(path)

    # Only input requests notify; finishing is shown by the panel light alone.
    if state == "attention" and previous != "attention":
        notify(f"{project}: needs you", event.get("message") or "Claude is waiting for your input.")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "hook":
        hook(sys.argv[2])
    else:
        sys.exit(__doc__)
