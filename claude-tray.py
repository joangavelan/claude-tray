#!/usr/bin/env python3
"""Traffic-light tray indicator for Claude Code sessions.

  claude-tray.py              run the indicator
  claude-tray.py hook STATE   called by Claude Code hooks; reads the hook JSON on stdin
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

STATE_DIR = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "claude-tray"
ICON_DIR = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "claude-tray" / "icons"

# Aggregate priority: the most urgent session decides the light.
PRIORITY = {"attention": 3, "working": 2, "done": 1, "idle": 0}
COLORS = {"attention": "#e5484d", "working": "#f5a623", "done": "#30a46c", "idle": "#8b8d98", "none": "#8b8d98"}
LABELS = {"attention": "needs you", "working": "working", "done": "finished", "idle": "idle"}


def find_claude_pid():
    # The hook runs in a shell spawned by Claude; walk up to the `claude` process so the
    # tray can drop sessions whose terminal was closed without SessionEnd firing.
    pid = os.getppid()
    while pid > 1:
        try:
            if Path(f"/proc/{pid}/comm").read_text().strip() == "claude":
                return pid
            pid = int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            return None
    return None


def notify(title, body, urgency="normal"):
    subprocess.Popen(
        ["notify-send", "-a", "Claude Code", "-u", urgency, "-i", str(icon_path("done", "idle")), title, body],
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

    cwd = event.get("cwd") or os.getcwd()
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

    # Only input requests notify; finishing is shown by the tray light alone.
    if state == "attention" and previous != "attention":
        notify(f"{project}: needs you", event.get("message") or "Claude is waiting for your input.")


MASCOT_COLOR = "#d97757"
UNIT = 1.5  # px per mascot pixel; the 14x9 grid fills ~14px of a 16px-tall panel icon
# Poses per state, cycled by the tray: the mascot walks while working and waves when it needs you.
# Still states alternate two identical copies ("idle", "still") so the icon keeps being re-sent:
# the AppIndicator extension drops a wide icon whose load exceeds 1s and then ignores further
# requests for that same file, which would leave the panel showing the previous state.
FRAMES = {
    "none": ["idle", "still"],
    "idle": ["idle", "still"],
    "done": ["idle", "still"],
    "working": ["walk-a", "walk-b"],
    "attention": ["wave", "idle"],
}
STILL_EVERY = 4  # animation ticks between re-sends of a still icon (~1.8s)


def mascot_rects(pose):
    """Pixel rects (x, y, w, h, color) on a 14x9 grid."""
    arm_right_y = 1 if pose == "wave" else 2
    long_legs = {"walk-a": (3, 8), "walk-b": (5, 10)}.get(pose, (3, 5, 8, 10))
    rects = [
        (2, 0, 10, 6, MASCOT_COLOR),
        (0, 2, 2, 2, MASCOT_COLOR),
        (12, arm_right_y, 2, 2, MASCOT_COLOR),
        (3, 1, 1, 1, "#000"),
        (10, 1, 1, 1, "#000"),
    ]
    rects += [(x, 6, 1, 3 if x in long_legs else 2, MASCOT_COLOR) for x in (3, 5, 8, 10)]
    return rects


def icon_path(state, pose):
    return ICON_DIR / f"claude-tray-{state}-{pose}.svg"


def write_icons():
    # 35x16: the AppIndicator extension draws icons at least 1.5:1 wide at native size
    # instead of squeezing them into a square, which keeps mascot and dot side by side.
    ICON_DIR.mkdir(parents=True, exist_ok=True)
    for state, poses in FRAMES.items():
        color = COLORS[state]
        dim = ' opacity="0.45"' if state == "none" else ""
        dot = (f'<circle cx="30.5" cy="8" r="3.25" fill="none" stroke="{color}" stroke-width="1.5"/>'
               if state == "none" else f'<circle cx="30.5" cy="8" r="4" fill="{color}"/>')
        for pose in poses:
            pixels = "".join(
                f'<rect x="{x * UNIT}" y="{y * UNIT}" width="{w * UNIT}" height="{h * UNIT}" fill="{c}"/>'
                for x, y, w, h, c in mascot_rects(pose)
            )
            svg = (
                '<svg xmlns="http://www.w3.org/2000/svg" width="35" height="16" viewBox="0 0 35 16">'
                f'<g transform="translate(0 1.25)" shape-rendering="crispEdges"{dim}>{pixels}</g>{dot}</svg>'
            )
            # Replace atomically: the panel may read an icon while a restarting tray rewrites it.
            path = icon_path(state, pose)
            if not path.exists() or path.read_text() != svg:
                tmp = path.with_suffix(".tmp")
                tmp.write_text(svg)
                tmp.replace(path)


def load_sessions():
    sessions = []
    for path in STATE_DIR.glob("*.json"):
        try:
            record = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        pid = record.get("pid")
        if pid and not Path(f"/proc/{pid}").exists():
            path.unlink(missing_ok=True)
            continue
        record["id"] = path.stem
        sessions.append(record)
    # Stable order, so each session keeps its place in the panel while its state changes.
    sessions.sort(key=lambda r: (r["project"], r["id"]))
    seen = {}
    for r in sessions:
        seen[r["project"]] = seen.get(r["project"], 0) + 1
        name = r["project"] if len(r["project"]) <= 18 else r["project"][:17] + "…"
        r["label"] = name if seen[r["project"]] == 1 else f"{name} {seen[r['project']]}"
    return sessions


def ago(seconds):
    # Minute granularity keeps the menu from rebuilding (and closing) every second.
    seconds = int(seconds)
    if seconds < 60:
        return "<1m"
    if seconds < 3600:
        return f"{seconds // 60}m"
    return f"{seconds // 3600}h{seconds % 3600 // 60:02d}m"


def run_tray():
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("AyatanaAppIndicator3", "0.1")
    from gi.repository import AyatanaAppIndicator3 as AppIndicator, GLib, Gtk

    write_icons()
    STATE_DIR.mkdir(parents=True, exist_ok=True)

    # One panel icon per session. Indicators are pooled and hidden rather than dropped:
    # AppIndicator has no explicit destroy, and reusing them keeps their panel order.
    slots = []

    def slot(i):
        while len(slots) <= i:
            ind = AppIndicator.Indicator.new(
                f"claude-tray-{len(slots)}", str(icon_path("none", "idle")),
                AppIndicator.IndicatorCategory.APPLICATION_STATUS,
            )
            ind.set_title("Claude Code")
            slots.append({"indicator": ind, "state": None, "frame": 0, "label": None})
        return slots[i]

    def show(sl):
        poses = FRAMES[sl["state"]]
        sl["indicator"].set_icon_full(str(icon_path(sl["state"], poses[sl["frame"] % len(poses)])), LABELS.get(sl["state"], "no sessions"))

    ticks = {"n": 0}

    def animate():
        ticks["n"] += 1
        for sl in slots:
            if not sl["state"]:
                continue
            if sl["state"] in ("working", "attention") or ticks["n"] % STILL_EVERY == 0:
                sl["frame"] += 1
                show(sl)
        return True

    last = {"signature": None}

    def build_menu(sessions, now):
        menu = Gtk.Menu()
        if not sessions:
            item = Gtk.MenuItem(label="No Claude sessions")
            item.set_sensitive(False)
            menu.append(item)
        for s in sessions:
            dot = {"attention": "🔴", "working": "🟡", "done": "🟢"}.get(s["state"], "⚪")
            item = Gtk.MenuItem(label=f"{dot}  {s['label']} — {LABELS.get(s['state'], s['state'])} · {ago(now - s['since'])}")
            item.set_sensitive(False)
            menu.append(item)
        menu.append(Gtk.SeparatorMenuItem())
        quit_item = Gtk.MenuItem(label="Quit")
        quit_item.connect("activate", lambda _: Gtk.main_quit())
        menu.append(quit_item)
        menu.show_all()
        return menu

    def refresh():
        sessions = load_sessions()
        now = time.time()
        # Rebuild only when something visible changed; rebuilding an open menu closes it.
        signature = tuple((s["id"], s["label"], s["state"], ago(now - s["since"])) for s in sessions)
        if signature == last["signature"]:
            return True
        last["signature"] = signature

        # A lone session (or none) keeps the plain mascot; labels appear only to tell several apart.
        shown = [(s["state"], s["label"] if len(sessions) > 1 else "") for s in sessions] or [("none", "")]
        for i, (state, label) in enumerate(shown):
            sl = slot(i)
            sl["indicator"].set_menu(build_menu(sessions, now))
            if sl["state"] != state:
                sl["state"], sl["frame"] = state, 0
                show(sl)
            if sl["label"] != label:
                sl["label"] = label
                sl["indicator"].set_label(label, "")
            sl["indicator"].set_status(AppIndicator.IndicatorStatus.ACTIVE)
        for sl in slots[len(shown):]:
            sl["state"] = None
            sl["indicator"].set_status(AppIndicator.IndicatorStatus.PASSIVE)
        return True

    refresh()
    GLib.timeout_add_seconds(1, refresh)
    GLib.timeout_add(450, animate)
    Gtk.main()


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "hook":
        hook(sys.argv[2])
    else:
        run_tray()
