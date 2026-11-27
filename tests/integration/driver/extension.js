// Runs inside a throwaway headless shell and drives the Scooch extension.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const sleep = ms => new Promise(resolve =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)));

export default class Driver extends Extension {
    enable() {
        this._run().catch(e => this._log(`ERROR ${e}\n${e.stack}`)).finally(() => this._log('DONE'));
    }

    disable() {}

    _log(line) {
        const file = Gio.File.new_for_path(GLib.getenv('SCOOCH_LOG'));
        const stream = file.append_to(Gio.FileCreateFlags.NONE, null);
        stream.write_all(`${line}\n`, null);
        stream.close(null);
    }

    _check(ok, message, extra = '') {
        this._log(`${ok ? 'PASS' : 'FAIL'} ${message}${ok ? '' : ` ${extra}`}`);
    }

    _window(title) {
        return global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === title);
    }

    _rect(title) {
        const r = this._window(title).get_frame_rect();
        return [r.x, r.y, r.width, r.height];
    }

    _dump(...titles) {
        return titles.map(t => `${t}=${JSON.stringify(this._rect(t))}`).join(' ');
    }

    // True when the windows fill the work area without overlapping.
    _fills(area, ...titles) {
        const rects = titles.map(t => this._rect(t));
        const overlap = rects.some(([x, y, w, h], i) => rects.some(([x2, y2, w2, h2], j) =>
            i < j && x < x2 + w2 && x2 < x + w && y < y2 + h2 && y2 < y + h));
        const covered = rects.reduce((sum, [, , w, h]) => sum + w * h, 0);
        return !overlap && covered > 0.94 * area.width * area.height;
    }

    async _drag(from, to, button) {
        const time = () => GLib.get_monotonic_time();
        const press = Clutter.ButtonState.PRESSED;
        const release = Clutter.ButtonState.RELEASED;
        this._pointer.notify_absolute_motion(time(), ...from);
        await sleep(200);
        this._keyboard.notify_keyval(time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        await sleep(100);
        this._pointer.notify_button(time(), button, press);
        await sleep(200);
        for (let i = 1; i <= 10; i++) {
            this._pointer.notify_absolute_motion(time(),
                from[0] + (to[0] - from[0]) * i / 10, from[1] + (to[1] - from[1]) * i / 10);
            await sleep(80);
        }
        await sleep(400);
        this._pointer.notify_button(time(), button, release);
        await sleep(100);
        this._keyboard.notify_keyval(time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        await sleep(1000);
    }

    async _click(point) {
        const time = () => GLib.get_monotonic_time();
        this._pointer.notify_absolute_motion(time(), ...point);
        await sleep(200);
        this._pointer.notify_button(time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await sleep(80);
        this._pointer.notify_button(time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await sleep(900);
    }

    async _screenshot(name) {
        const file = Gio.File.new_for_path(`${GLib.getenv('SCOOCH_SHOTS')}/${name}.png`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        const shooter = new Shell.Screenshot();
        await new Promise(resolve => shooter.screenshot(false, stream, (o, result) => {
            shooter.screenshot_finish(result);
            resolve();
        }));
        stream.close(null);
    }

    // Stacks, tabs, active hint, animations and keyboard resizing.
    async _extras(area, manager, lookup) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const settings = lookup().stateObj.getSettings();
        const decorations = () => manager()._decorations;
        const tabBars = () => [...decorations()._tabBars.values()];
        const hint = () => decorations()._hint;
        const focus = async t => {
            this._window(t).activate(global.get_current_time());
            await sleep(900);
        };
        const tree = () => manager()._treeOf(this._window('A'));
        const titles = () => tree().stackOf(this._window('A'))?.items.map(w => w.get_title());
        const focused = () => global.display.focus_window?.get_title();
        const top = (...names) => global.display
            .sort_windows_by_stacking(names.map(n => this._window(n))).at(-1).get_title();
        const center = t => {
            const [x, y, w, h] = this._rect(t);
            return [x + w / 2, y + h / 2];
        };

        // Active hint
        await focus('A');
        const around = () => {
            const [x, y, w, h] = this._rect(focused());
            return same([hint().x, hint().y, hint().width, hint().height],
                [x - 3, y - 3, w + 6, h + 6]);
        };
        this._check(hint()?.visible && around(), 'hint surrounds the focused window');
        await focus('B');
        this._check(hint().visible && around(), 'hint follows the focus');
        this._window('B').maximize();
        await sleep(900);
        this._check(!hint().visible, 'no hint on maximized windows');
        this._window('B').unmaximize();
        await sleep(900);

        // Stacking
        await focus('A');
        const tile = this._rect('A');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_s);
        this._check(same(titles(), ['A']) && tabBars().length === 1 &&
            this._rect('A')[1] === tile[1] + 34 && this._rect('A')[3] === tile[3] - 34,
        'Super+S creates a stack', `${titles()} ${this._dump('A')} was ${tile}`);
        this._check(hint().y === tile[1] - 3, 'hint includes the tabs', `${hint().y}`);

        await this._drag(center('B'), center('A'), Clutter.BUTTON_PRIMARY);
        this._check(same(titles(), ['A', 'B']) && same(this._rect('A'), this._rect('B')) &&
            top('A', 'B') === 'B', 'drag onto a stack joins it', `${titles()} ${this._dump('A', 'B')}`);
        await this._screenshot('stack');

        const bar = tabBars()[0].actor;
        // Near the lower edge, right next to the window.
        await this._click([bar.x + bar.width * 0.2, bar.y + bar.height - 4]);
        this._check(focused() === 'A' && top('A', 'B') === 'A', 'clicking a tab shows the window',
            `focus ${focused()} bar ${[bar.x, bar.y, bar.width, bar.height]}`);

        await this._press(Clutter.KEY_Super_L, Clutter.KEY_Right);
        this._check(focused() === 'B' && top('A', 'B') === 'B', 'focus right goes to the next tab', focused());
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_Left);
        this._check(focused() === 'A', 'focus left goes to the previous tab', focused());

        manager().move('right');
        await sleep(900);
        this._check(same(titles(), ['B', 'A']), 'move reorders tabs', titles());

        this._window('A').minimize();
        await sleep(900);
        this._window('A').unminimize();
        await sleep(1200);
        this._check(same(titles(), ['B', 'A']), 'unminimized window rejoins its stack', titles());

        await this._open('E');
        this._check(same(titles(), ['B', 'A', 'E']), 'new window joins the focused stack', titles());
        this._window('E').delete(global.get_current_time());
        await sleep(1200);
        this._check(same(titles(), ['B', 'A']) && ['A', 'B'].includes(focused()),
            'closing a tab focuses another one', `${titles()} ${focused()}`);

        await focus('A');
        manager().move('right');
        await sleep(900);
        this._check(same(titles(), ['A']) || titles() === undefined,
            'moving past the last tab leaves the stack', titles());
        this._check(!same(this._rect('A'), this._rect('B')), 'left windows are tiled apart',
            this._dump('A', 'B'));

        // Super+S again spreads the stack that B still owns.
        await focus('B');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_s);
        this._check(tabBars().length === 0 && this._fills(area, 'A', 'B', 'D'),
            'Super+S dissolves the stack', this._dump('A', 'B', 'D'));

        // Animations
        settings.set_int('animation-duration', 1000);
        await focus('A');
        const actor = this._window('A').get_compositor_private();
        const before = this._rect('A');
        manager().toggleOrientation();
        let moving = false;
        for (let i = 0; i < 20 && !moving; i++) {
            await sleep(40);
            moving = actor.scale_x !== 1 || actor.scale_y !== 1 ||
                actor.translation_x !== 0 || actor.translation_y !== 0;
        }
        this._check(moving, 'geometry changes are animated', `${before} ${this._dump('A')}`);
        await sleep(1600);
        this._check(actor.scale_x === 1 && actor.scale_y === 1 &&
            actor.translation_x === 0 && actor.translation_y === 0 && hint().visible,
        'animation ends cleanly');
        settings.reset('animation-duration');

        // Keyboard resize, tiled window
        // Pick a window with a neighbour on its right.
        manager().toggleOrientation();
        await sleep(900);
        const leftmost = ['A', 'B', 'D']
            .find(t => this._rect(t)[0] + this._rect(t)[2] < area.x + area.width - 20);
        this._log(`INFO resizing ${leftmost} of ${this._dump('A', 'B', 'D')}`);
        await focus(leftmost);
        const width = this._rect(leftmost)[2];
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_r);
        this._check(manager()._resizeMode.window === this._window(leftmost), 'Super+R enters resize mode');
        await this._press(Clutter.KEY_Right);
        await this._press(Clutter.KEY_Right);
        await this._screenshot('resize');
        this._check(Math.abs(this._rect(leftmost)[2] - width - 80) <= 2, 'resize mode grows the window',
            `${width} -> ${this._rect(leftmost)[2]}`);
        await this._press(Clutter.KEY_r);
        await this._press(Clutter.KEY_Right);
        this._check(Math.abs(this._rect(leftmost)[2] - width - 40) <= 2, 'R switches to shrinking',
            `${width} -> ${this._rect(leftmost)[2]}`);
        await this._press(Clutter.KEY_Escape);
        this._check(!manager()._resizeMode.window && focused() === leftmost,
            'Escape leaves resize mode', focused());

        // Keyboard resize, floating window
        manager().toggleFloating();
        await sleep(1200);
        const floating = this._rect(leftmost);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_Shift_L, Clutter.KEY_r);
        await this._press(Clutter.KEY_Left);
        await this._press(Clutter.KEY_Return);
        this._check(this._rect(leftmost)[2] === floating[2] - 40 &&
            this._rect(leftmost)[0] === floating[0] + 40, 'resize mode shrinks a floating window',
        `${floating} -> ${this._rect(leftmost)}`);
        manager().toggleFloating();
        await sleep(1200);

        // Disabling with a stack leaves nothing behind.
        await focus('A');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_s);
        await this._drag(center('B'), center('A'), Clutter.BUTTON_PRIMARY);
        const decorationActors = () => global.window_group.get_children()
            .filter(c => c.style_class?.startsWith('scooch')).length;
        this._check(decorationActors() >= 2, 'decorations present', `${decorationActors()}`);
        Main.extensionManager.disableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        this._check(decorationActors() === 0 && !same(this._rect('A'), this._rect('B')),
            'disable removes decorations and restores windows', this._dump('A', 'B'));
        Main.extensionManager.enableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
    }

    async _press(...keys) {
        const time = () => GLib.get_monotonic_time();
        for (const key of keys) {
            this._keyboard.notify_keyval(time(), key, Clutter.KeyState.PRESSED);
            await sleep(50);
        }
        for (const key of keys.reverse()) {
            this._keyboard.notify_keyval(time(), key, Clutter.KeyState.RELEASED);
            await sleep(50);
        }
        await sleep(1200);
    }

    async _open(title) {
        const script = GLib.getenv('SCOOCH_WINDOW');
        this._procs.push(Gio.Subprocess.new(['gjs', '-m', script, title], Gio.SubprocessFlags.NONE));
        for (let i = 0; i < 100 && !this._window(title); i++)
            await sleep(100);
        await sleep(700);
        this._window(title).activate(global.get_current_time());
        await sleep(300);
    }

    async _run() {
        this._procs = [];
        await sleep(2000);
        Main.overview.hide();
        await sleep(1000);

        const lookup = () => Main.extensionManager.lookup('scooch@astolfisullaluna.it');
        const manager = () => lookup().stateObj._manager;
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

        // Windows opened before the extension is enabled.
        await this._open('A');
        this._window('A').move_resize_frame(true, 100, 120, 500, 350);
        await sleep(500);
        const originalA = this._rect('A');
        await this._open('B');
        this._window('B').move_resize_frame(true, 640, 300, 450, 320);
        await sleep(500);
        const originalB = this._rect('B');

        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        const maximizeBefore = wm.get_strv('maximize');

        Main.extensionManager.enableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        this._check(lookup().state === 1 && !lookup().error, 'extension enabled', lookup().error);
        this._check(!wm.get_strv('maximize').includes('<Super>Up'), 'conflicting shortcut freed',
            wm.get_strv('maximize'));

        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(0);
        const half = Math.round((area.width - 24) / 2);
        const fullHeight = area.height - 16;
        this._check(same(this._rect('A'), [area.x + 8, area.y + 8, half, fullHeight]) &&
            this._rect('B')[0] === area.x + 16 + half, 'two windows tiled side by side', this._dump('A', 'B'));

        await this._open('C');
        const initialC = this._rect('C');
        this._check(this._rect('C')[2] < area.width / 2 + 1 && this._rect('C')[3] < fullHeight / 2 + 1,
            'third window splits the focused one', this._dump('A', 'B', 'C'));

        manager().focus('left');
        await sleep(300);
        this._check(global.display.focus_window === this._window('A'), 'focus left');

        const beforeMove = [this._rect('B'), this._rect('C')];
        this._window('C').activate(global.get_current_time());
        await sleep(300);
        manager().move('up');
        await sleep(800);
        this._check(same(this._rect('C'), beforeMove[0]) && same(this._rect('B'), beforeMove[1]),
            'move swaps with the neighbour', this._dump('B', 'C'));

        manager().toggleOrientation();
        await sleep(800);
        this._check(this._rect('B')[1] === this._rect('C')[1], 'toggle orientation', this._dump('B', 'C'));

        this._window('A').activate(global.get_current_time());
        await sleep(300);
        manager().toggleFloating();
        await sleep(1000);
        this._check(same(this._rect('A'), originalA) && this._window('A').is_above(),
            'floating restores original geometry and stays above', `${this._dump('A')} want ${originalA}`);
        this._check(this._rect('B')[2] + this._rect('C')[2] > area.width - 40, 'others fill the space',
            this._dump('B', 'C'));
        manager().toggleFloating();
        await sleep(1000);
        this._check(this._fills(area, 'A', 'B', 'C') && !this._window('A').is_above(),
            'tiled again', this._dump('A', 'B', 'C'));

        this._window('B').minimize();
        await sleep(800);
        this._check(this._fills(area, 'A', 'C'), 'minimize frees the tile', this._dump('A', 'C'));
        this._window('B').unminimize();
        await sleep(1000);
        this._check(this._fills(area, 'A', 'B', 'C'), 'unminimize tiles again', this._dump('A', 'B', 'C'));

        this._window('C').maximize();
        await sleep(800);
        this._check(this._window('C').is_maximized(), 'maximize works while tiled');
        this._window('C').unmaximize();
        await sleep(1000);
        this._check(this._rect('C')[2] < area.width, 'unmaximize returns to the tile', this._dump('C'));

        manager().toggleWorkspaceTiling();
        await sleep(1200);
        this._check(same(this._rect('A'), originalA) && same(this._rect('B'), originalB),
            'tiling off restores geometry', `${this._dump('A', 'B')} want ${originalA} ${originalB}`);
        this._check(this._rect('C')[2] === 420, 'window opened while tiled gets its own size back',
            `${this._dump('C')} initial ${initialC}`);

        // A window maximized before tiling must be maximized again after it.
        this._window('B').maximize();
        await sleep(800);
        manager().toggleWorkspaceTiling();
        await sleep(1200);
        this._check(!this._window('B').is_maximized(), 'maximized window gets tiled', this._dump('B'));
        manager().toggleWorkspaceTiling();
        await sleep(1200);
        this._check(this._window('B').is_maximized(), 'maximized state restored');
        this._window('B').unmaximize();
        await sleep(1000);
        this._check(same(this._rect('B'), originalB), 'unmaximized geometry preserved',
            `${this._dump('B')} want ${originalB}`);

        // Move to another workspace and back.
        manager().toggleWorkspaceTiling();
        await sleep(1000);
        global.workspace_manager.append_new_workspace(false, global.get_current_time());
        this._window('A').change_workspace_by_index(1, false);
        await sleep(1000);
        this._check(this._rect('A')[3] === fullHeight && this._rect('A')[2] === area.width - 16,
            'alone on another workspace fills it', this._dump('A'));

        Main.extensionManager.disableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        this._check(same(this._rect('A'), originalA) && same(this._rect('B'), originalB),
            'disable restores geometry', `${this._dump('A', 'B')} want ${originalA} ${originalB}`);
        this._check(same(wm.get_strv('maximize'), maximizeBefore), 'system shortcuts restored',
            wm.get_strv('maximize'));

        Main.extensionManager.enableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        this._check(lookup().state === 1 && !lookup().error, 'enables a second time', lookup().error);
        this._window('C').delete(global.get_current_time());
        await sleep(1000);
        this._check(this._rect('B')[2] === area.width - 16, 'closing a window frees its space',
            this._dump('B'));

        // Real input: keybindings, mouse drag and mouse resize.
        const seat = global.stage.context.get_backend().get_default_seat();
        this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        global.workspace_manager.get_workspace_by_index(0).activate(global.get_current_time());
        this._window('A').change_workspace_by_index(0, false);
        await this._open('D');
        const center = t => {
            const [x, y, w, h] = this._rect(t);
            return [x + w / 2, y + h / 2];
        };

        const indicator = () => lookup().stateObj._indicator._toggle.checked;
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_y);
        this._check(!manager().isActiveWorkspaceTiled() && !indicator(), 'Super+Y turns tiling off');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_y);
        this._check(manager().isActiveWorkspaceTiled() && indicator() &&
            this._fills(area, 'A', 'B', 'D'), 'Super+Y turns tiling on', this._dump('A', 'B', 'D'));

        let first = this._rect('A');
        let second = this._rect('D');
        await this._drag(center('A'), center('D'), Clutter.BUTTON_PRIMARY);
        this._check(same(this._rect('A'), second) && same(this._rect('D'), first),
            'drag to the centre swaps', `${this._dump('A', 'B', 'D')} was A=${first} D=${second}`);

        const [x, y, w, h] = this._rect('D');
        await this._drag(center('A'), [x + w / 2, y + h - 10], Clutter.BUTTON_PRIMARY);
        this._check(this._rect('A')[1] > this._rect('D')[1] && this._rect('A')[0] === this._rect('D')[0] &&
            this._fills(area, 'A', 'B', 'D'), 'drag to an edge splits', this._dump('A', 'B', 'D'));

        // Resize the leftmost window from its right side.
        const left = ['A', 'B', 'D'].sort((a, b) => this._rect(a)[0] - this._rect(b)[0])[0];
        const [lx, ly, lw, lh] = this._rect(left);
        await this._drag([lx + lw - 30, ly + lh / 2], [lx + lw + 120, ly + lh / 2], Clutter.BUTTON_MIDDLE);
        this._check(this._rect(left)[2] > lw + 100 && this._fills(area, 'A', 'B', 'D'),
            'mouse resize moves the divider', `${this._dump('A', 'B', 'D')} width was ${lw}`);

        lookup().stateObj.getSettings().set_strv('floating-wm-classes', [this._window('D').get_wm_class()]);
        await sleep(1000);
        this._check(this._fills(area, 'A', 'B', 'D') === false, 'class exception floats windows',
            this._dump('A', 'B', 'D'));
        lookup().stateObj.getSettings().reset('floating-wm-classes');
        await sleep(1000);

        await this._extras(area, manager, lookup);

        Main.extensionManager.openExtensionPrefs('scooch@astolfisullaluna.it', '', {});
        await sleep(4000);
        const prefs = global.get_window_actors().map(a => a.meta_window)
            .find(win => !['A', 'B', 'D'].includes(win.get_title()));
        this._check(!!prefs, 'preferences window opens');
        this._log(`INFO preferences title: ${prefs?.get_title()}`);

        this._procs.forEach(p => p.force_exit());
    }
}
