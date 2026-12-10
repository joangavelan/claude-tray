import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const STATE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'claude-tray']);
const POLL_SECONDS = 1;
const FRAME_MS = 450;
// After Zed switches project, give it a moment to settle before sending it a shortcut.
const ZED_SETTLE_MS = 250;
// Ctrl+Alt+Shift+J, free in both GNOME's and Zed's default bindings.
const ZED_FOCUS_KEYS = [Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_Shift_L, Clutter.KEY_j];

const COLORS = {attention: '#e5484d', working: '#f5a623', done: '#30a46c', idle: '#8b8d98', none: '#8b8d98'};
const LABELS = {attention: 'needs you', working: 'working', done: 'finished', idle: 'idle'};
const DOTS = {attention: '🔴', working: '🟡', done: '🟢'};
const MASCOT_COLOR = '#d97757';
const UNIT = 1.5; // px per mascot pixel; the 14x9 grid fills ~14px of the 16px-tall icon
const FRAMES = {working: ['walk-a', 'walk-b'], attention: ['wave', 'idle']};

const decoder = new TextDecoder();

function readText(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return decoder.decode(bytes);
    } catch {
        return null;
    }
}

function parentPid(pid) {
    // The command name in /proc/PID/stat may contain spaces or parentheses; the fields
    // after the last ')' are fixed: state, then the parent PID.
    const stat = readText(`/proc/${pid}/stat`);
    return stat ? Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) : 0;
}

function loadSessions() {
    const sessions = [];
    let dir;
    try {
        dir = GLib.Dir.open(STATE_DIR, 0);
    } catch {
        return sessions;
    }
    for (let name = dir.read_name(); name !== null; name = dir.read_name()) {
        if (!name.endsWith('.json'))
            continue;
        const path = GLib.build_filenamev([STATE_DIR, name]);
        let record;
        try {
            record = JSON.parse(readText(path));
        } catch {
            continue;
        }
        if (!record)
            continue;
        if (record.pid && !GLib.file_test(`/proc/${record.pid}`, GLib.FileTest.EXISTS)) {
            GLib.unlink(path);
            continue;
        }
        record.id = name.slice(0, -'.json'.length);
        sessions.push(record);
    }
    dir.close();

    // Stable order, so each session keeps its place in the panel while its state changes.
    sessions.sort((a, b) => a.project.localeCompare(b.project) || a.id.localeCompare(b.id));
    const seen = {};
    for (const s of sessions) {
        seen[s.project] = (seen[s.project] ?? 0) + 1;
        const name = s.project.length <= 18 ? s.project : `${s.project.slice(0, 17)}…`;
        s.label = seen[s.project] === 1 ? name : `${name} ${seen[s.project]}`;
    }
    return sessions;
}

function ago(since) {
    const seconds = Math.floor(Date.now() / 1000 - since);
    if (seconds < 60)
        return '<1m';
    if (seconds < 3600)
        return `${Math.floor(seconds / 60)}m`;
    return `${Math.floor(seconds / 3600)}h${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}m`;
}

// Window of the terminal or editor running the session. On Wayland only the shell can raise
// another app's window, which is why this lives in an extension. Tabs and panes inside a
// window are out of reach: neither Zed nor Ptyxis exposes a way to select one from outside.
function findWindow(session) {
    const chain = new Set();
    for (let pid = session.pid; pid > 1 && !chain.has(pid); pid = parentPid(pid))
        chain.add(pid);

    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null); // most recent first
    const owned = windows.filter(w => chain.has(w.get_pid()));

    // One app process often owns several windows (every Zed window is one zed-editor), so
    // prefer the window whose title names the session's folder or one of its parents.
    const home = GLib.get_home_dir();
    const folders = [];
    for (let dir = session.cwd; dir && dir !== home && dir !== '/'; dir = GLib.path_get_dirname(dir))
        folders.push(GLib.path_get_basename(dir));

    for (const pool of [owned, owned.length ? [] : windows]) {
        for (const folder of folders) {
            const match = pool.find(w => (w.get_title() ?? '').includes(folder));
            if (match)
                return match;
        }
    }
    return owned[0] ?? null;
}

// Zed's CLI for the Zed process that owns `window`, or null when the window isn't Zed's.
// The official tarball keeps the CLI at bin/zed beside libexec/zed-editor; distro packages
// put it on PATH, sometimes as `zeditor`.
function zedCli(window) {
    let exe;
    try {
        exe = GLib.file_read_link(`/proc/${window.get_pid()}/exe`);
    } catch {
        return null;
    }
    if (!GLib.path_get_basename(exe).startsWith('zed'))
        return null;
    const bundled = GLib.build_filenamev([GLib.path_get_dirname(GLib.path_get_dirname(exe)), 'bin', 'zed']);
    if (GLib.file_test(bundled, GLib.FileTest.IS_EXECUTABLE))
        return bundled;
    return GLib.find_program_in_path('zed') ?? GLib.find_program_in_path('zeditor');
}

function setColor(cr, hex, alpha = 1) {
    const n = parseInt(hex.slice(1), 16);
    cr.setSourceRGBA((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, alpha);
}

function mascotRects(pose) {
    const armRightY = pose === 'wave' ? 1 : 2;
    const longLegs = {'walk-a': [3, 8], 'walk-b': [5, 10]}[pose] ?? [3, 5, 8, 10];
    return [
        [2, 0, 10, 6, MASCOT_COLOR],
        [0, 2, 2, 2, MASCOT_COLOR],
        [12, armRightY, 2, 2, MASCOT_COLOR],
        [3, 1, 1, 1, '#000000'],
        [10, 1, 1, 1, '#000000'],
        ...[3, 5, 8, 10].map(x => [x, 6, 1, longLegs.includes(x) ? 3 : 2, MASCOT_COLOR]),
    ];
}

const HOVER_STYLE = 'background-color: rgba(255, 255, 255, 0.12); border-radius: 99px;';

const SessionItem = GObject.registerClass(
class SessionItem extends St.BoxLayout {
    _init(tray) {
        super._init({reactive: true, track_hover: true, y_expand: true, style: 'spacing: 5px; padding: 0 6px;'});
        this._tray = tray;
        this.session = null;
        this.state = 'none';
        this.frame = 0;

        this._mascot = new St.DrawingArea({style: 'width: 35px; height: 16px;', y_align: Clutter.ActorAlign.CENTER});
        this._mascot.connect('repaint', area => this._paint(area));
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._mascot);
        this.add_child(this._label);

        // Each session gets its own hover highlight, since the whole row is one panel button.
        this.connect('notify::hover', () => {
            this.style = `spacing: 5px; padding: 0 6px; ${this.hover && this.session ? HOVER_STYLE : ''}`;
        });
    }

    update(session) {
        this.session = session;
        const state = session?.state ?? 'none';
        if (state !== this.state) {
            this.state = state;
            this.frame = 0;
            this._mascot.queue_repaint();
        }
        this._label.text = session?.label ?? '';
        this._label.visible = !!session;
    }

    tick() {
        if (FRAMES[this.state]) {
            this.frame++;
            this._mascot.queue_repaint();
        }
    }

    vfunc_button_press_event(event) {
        if (event.get_button() === Clutter.BUTTON_PRIMARY && this.session) {
            this._tray.focus(this.session);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE; // right click: the row's menu
    }

    _paint(area) {
        const cr = area.get_context();
        const [, height] = area.get_surface_size();
        const scale = height / 16;
        cr.scale(scale, scale);

        const poses = FRAMES[this.state] ?? ['idle'];
        const alpha = this.state === 'none' ? 0.45 : 1;
        cr.save();
        cr.translate(0, 1.25);
        for (const [x, y, w, h, color] of mascotRects(poses[this.frame % poses.length])) {
            setColor(cr, color, alpha);
            cr.rectangle(x * UNIT, y * UNIT, w * UNIT, h * UNIT);
            cr.fill();
        }
        cr.restore();

        setColor(cr, COLORS[this.state]);
        if (this.state === 'none') {
            cr.setLineWidth(1.5);
            cr.arc(30.5, 8, 3.25, 0, 2 * Math.PI);
            cr.stroke();
        } else {
            cr.arc(30.5, 8, 4, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }
});

// All sessions live in one panel button so other tray icons can't land between them.
const SessionRow = GObject.registerClass(
class SessionRow extends PanelMenu.Button {
    _init(tray) {
        super._init(0.5, 'Claude Code sessions', false);
        // PanelMenu.Button opens its menu from a click gesture on any click. Turn it off so a
        // left click on a mascot reaches that SessionItem; right click opens the menu here.
        this._clickGesture?.set_enabled(false);
        this.track_hover = false; // hover is shown per session instead
        this._tray = tray;
        this.box = new St.BoxLayout({style: 'spacing: 2px;'});
        this.add_child(this.box);
    }

    vfunc_button_press_event(event) {
        const button = event.get_button();
        if (button === Clutter.BUTTON_PRIMARY || button === Clutter.BUTTON_SECONDARY) {
            if (!this.menu.isOpen)
                this._tray.fillMenu(this.menu);
            this.menu.toggle();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

export default class ClaudeTrayExtension extends Extension {
    enable() {
        this._items = new Map(); // session id ('' for the no-sessions placeholder) -> SessionItem
        this._sessions = [];
        this._row = new SessionRow(this);
        Main.panel.addToStatusArea('claude-tray', this._row, 0, 'right');
        this._refresh();
        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._frameId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FRAME_MS, () => {
            for (const item of this._items.values())
                item.tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        GLib.source_remove(this._pollId);
        GLib.source_remove(this._frameId);
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
        this._keyboard = null;
        this._row.destroy();
        this._row = null;
        this._items = null;
        this._sessions = null;
    }

    _refresh() {
        this._sessions = loadSessions();
        const wanted = this._sessions.length ? this._sessions : [null];

        const keep = new Set(wanted.map(s => s?.id ?? ''));
        for (const [id, item] of this._items) {
            if (!keep.has(id)) {
                item.destroy();
                this._items.delete(id);
            }
        }

        wanted.forEach((session, index) => {
            const id = session?.id ?? '';
            let item = this._items.get(id);
            if (!item) {
                item = new SessionItem(this);
                this._row.box.add_child(item);
                this._items.set(id, item);
            }
            this._row.box.set_child_at_index(item, index);
            item.update(session);
        });
    }

    fillMenu(menu) {
        menu.removeAll();
        if (!this._sessions.length) {
            const item = new PopupMenu.PopupMenuItem('No Claude sessions');
            item.setSensitive(false);
            menu.addMenuItem(item);
            return;
        }
        for (const s of this._sessions) {
            const dot = DOTS[s.state] ?? '⚪';
            const item = new PopupMenu.PopupMenuItem(`${dot}  ${s.label} — ${LABELS[s.state] ?? s.state} · ${ago(s.since)}`);
            item.connect('activate', () => this.focus(s));
            menu.addMenuItem(item);
        }
    }

    focus(session) {
        const window = findWindow(session);
        if (!window) {
            Main.notify('Claude Tray', `Couldn't find the window for ${session.label}.`);
            return;
        }
        Main.activateWindow(window);

        // A Zed window can hold several projects (its sidebar). Opening a folder that is
        // already open makes Zed switch to that project instead of opening a new window.
        const cli = zedCli(window);
        if (!cli || !session.cwd)
            return;
        let proc;
        try {
            proc = Gio.Subprocess.new([cli, session.cwd], Gio.SubprocessFlags.NONE);
        } catch (e) {
            console.error(`claude-tray: ${cli} failed: ${e.message}`);
            return;
        }
        proc.wait_async(null, () => {
            if (this._settleId)
                GLib.source_remove(this._settleId);
            this._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ZED_SETTLE_MS, () => {
                this._settleId = 0;
                this._focusZedPane(window);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    // Zed lets no other program focus its terminal, so press a shortcut that the user's Zed
    // keymap binds to focusing the terminal panel (see README). Sent only while that Zed
    // window has focus, so the keystroke can't land in another app.
    _focusZedPane(window) {
        if (!this._row || global.display.focus_window !== window)
            return;
        this._keyboard ??= global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const time = GLib.get_monotonic_time();
        for (const key of ZED_FOCUS_KEYS)
            this._keyboard.notify_keyval(time, key, Clutter.KeyState.PRESSED);
        for (const key of [...ZED_FOCUS_KEYS].reverse())
            this._keyboard.notify_keyval(time, key, Clutter.KeyState.RELEASED);
    }
}
