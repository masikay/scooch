// Runs inside a throwaway headless shell and drives the Scooch extension.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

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

    async _drag(from, to, button, beforeDrop = null, modifier = true) {
        const time = () => GLib.get_monotonic_time();
        const press = Clutter.ButtonState.PRESSED;
        const release = Clutter.ButtonState.RELEASED;
        this._pointer.notify_absolute_motion(time(), ...from);
        await sleep(200);
        if (modifier)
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
        await beforeDrop?.();
        this._pointer.notify_button(time(), button, release);
        await sleep(100);
        if (modifier)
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

    // A window on a half of the screen can be moved to any other half.
    async _halves(area, lookup) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const manager = () => lookup().stateObj._manager;
        this._window('D').minimize();
        await sleep(900);
        this._window('A').activate(global.get_current_time());
        await sleep(900);
        if (this._rect('A')[1] === this._rect('B')[1]) {
            manager().toggleOrientation();
            await sleep(900);
        }
        const width = Math.round((area.width - 24) / 2);
        const height = Math.round((area.height - 24) / 2);
        const half = {
            left: [area.x + 8, area.y + 8, width, area.height - 16],
            right: [area.x + 16 + width, area.y + 8, area.width - 24 - width, area.height - 16],
            up: [area.x + 8, area.y + 8, area.width - 16, height],
            down: [area.x + 8, area.y + 16 + height, area.width - 16, area.height - 24 - height],
        };
        const keys = {
            left: Clutter.KEY_Left, right: Clutter.KEY_Right, up: Clutter.KEY_Up, down: Clutter.KEY_Down,
        };
        const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1);
        for (const direction of ['left', 'right', 'up', 'left', 'down', 'right']) {
            await this._press(Clutter.KEY_Super_L, Clutter.KEY_Shift_L, keys[direction]);
            // Between opposite halves the two windows simply swap.
            this._check(near(this._rect('A'), half[direction]),
                `Super+Shift+${direction} gives the ${direction} half`, this._dump('A', 'B'));
        }
        this._check(!same(this._rect('A'), this._rect('B')), 'the other window keeps the rest');
        this._window('D').unminimize();
        await sleep(1200);
    }

    // Tab bar and "Stack" band take the colors of the theme.
    async _themedStacks(lookup) {
        const manager = () => lookup().stateObj._manager;
        const hex = c => [c.red, c.green, c.blue].map(v => v.toString(16).padStart(2, '0')).join('');
        const colors = actor => {
            const node = actor.get_theme_node();
            return [hex(node.get_background_color()), hex(node.get_foreground_color())].join();
        };
        const css = Gio.File.new_for_path(`${GLib.getenv('XDG_DATA_HOME')}/stack-light.css`);
        css.replace_contents('.modal-dialog { background-color: #e6e9ef; color: #4c4f69; } ' +
            '.button.default { background-color: #179299; color: #eff1f5; }',
        null, false, Gio.FileCreateFlags.NONE, null);
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();

        this._window('A').activate(global.get_current_time());
        await sleep(900);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
        theme.load_stylesheet(css);
        manager()._queueDecorations();
        await sleep(900);
        const bar = [...manager()._decorations._tabBars.values()][0];
        const label = () => bar.actor.get_first_child().get_first_child().get_child().get_children().at(-1);
        this._check(colors(bar.actor) === 'e6e9ef,4c4f69' && colors(bar.backdrop).startsWith('e6e9ef') &&
            colors(label()).endsWith('4c4f69'), 'tab bar takes the colors of the theme',
        `${colors(bar.actor)} ${colors(bar.backdrop)} ${colors(label())}`);
        await this._screenshot('tabs-light');

        const [x, y, w] = this._rect('A');
        const [bx, by, bw, bh] = this._rect('B');
        const centre = [bx + bw / 2, by + bh / 2];
        let idle = null;
        let active = null;
        // Near the left edge: the middle of a stack would already join it.
        await this._drag(centre, [x + 25, y + 200], Clutter.BUTTON_PRIMARY, async () => {
            this._log(`INFO band idle over ${manager()._preview?.child.text}`);
            idle = colors(manager()._stackZone);
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + w / 2, y + 10);
            await sleep(500);
            active = colors(manager()._stackZone);
            await this._screenshot('band-light');
            // Back over its own tile so that nothing changes.
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...centre);
            await sleep(500);
        });
        this._check(idle === 'e6e9ef,4c4f69' && active === '179299,eff1f5',
            'the Stack band takes the colors of the theme', `${idle} then ${active}`);

        theme.unload_stylesheet(css);
        this._window('A').activate(global.get_current_time());
        await sleep(900);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
    }

    // Dragging a tab takes only its window out of the stack.
    async _unstackByTab(area, lookup) {
        const manager = () => lookup().stateObj._manager;
        const tree = () => manager()._treeOf(this._window('A'));
        const stacked = () => tree().stackOf(this._window('A'))?.items.map(w => w.get_title()).join();
        const together = () => tree().sameLeaf(this._window('A'), this._window('B'));
        const bar = () => [...manager()._decorations._tabBars.values()][0].actor;
        const tab = title => {
            const names = tree().stackOf(this._window('A')).items.map(w => w.get_title());
            const width = bar().width / names.length;
            return [bar().x + width * (names.indexOf(title) + 0.4), bar().y + bar().height / 2];
        };
        const stack = async () => {
            this._window('A').activate(global.get_current_time());
            await sleep(900);
            if (!stacked())
                await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
            if (!together()) {
                const [x, y, w] = this._rect('A');
                const [bx, by, bw, bh] = this._rect('B');
                await this._drag([bx + bw / 2, by + bh / 2], [x + w / 2, y + 10], Clutter.BUTTON_PRIMARY);
                await sleep(600);
            }
        };
        const dragTab = async (title, to, look = null) => {
            await this._drag(tab(title), to, Clutter.BUTTON_PRIMARY, look, false);
            await sleep(900);
        };
        let label = null;
        const read = () => (label = manager()._preview?.child.text);

        await stack();
        this._check(together(), 'stack ready for the tab tests', `${stacked()}`);
        let [x, y, w, h] = tree().rectOf(this._window('A')) ? Object.values(tree().rectOf(this._window('A'))) : [];

        await dragTab('B', [x + w / 2, y + h / 2], read);
        this._check(together() && !label, 'tab dropped on its own stack changes nothing', `${label}`);

        await dragTab('B', [x + w - 25, y + h / 2 + 30], read);
        this._check(!together() && label === 'Unstack' && this._rect('B')[0] > this._rect('A')[0] &&
            this._fills(area, 'A', 'B', 'D'),
        'dragging a tab to an edge unstacks it', `${label} ${this._dump('A', 'B', 'D')}`);
        this._check(!stacked() && manager()._decorations._tabBars.size === 0,
            'the window left alone loses its stack', `${stacked()}`);

        await stack();
        const d = this._rect('D');
        const stayed = this._rect('B');
        await dragTab('A', [d[0] + d[2] / 2, d[1] + d[3] / 2 + 30], read);
        // A now shares the tile of D. B keeps its place, and gets back the
        // room of the tab bar.
        this._check(!stacked() && manager()._decorations._tabBars.size === 0 &&
            this._rect('B')[3] === stayed[3] + 34, 'no tab bar is left behind',
        `${stacked()} ${stayed} -> ${this._rect('B')}`);
        this._check(!together() && label === 'Split' && this._rect('B')[0] === stayed[0] &&
            this._rect('A')[0] === d[0] && this._rect('D')[0] === d[0] && this._rect('D')[3] < d[3],
        'a tab dragged onto another window leaves alone', `${label} ${this._dump('A', 'B', 'D')}`);
        this._check(manager()._grab === null && !manager()._preview, 'the drag ends cleanly');
        if (stacked()) {
            this._window('A').activate(global.get_current_time());
            await sleep(900);
            await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
        }
        // Leave no stack behind for the following scenarios.
        for (const name of ['A', 'B', 'D']) {
            if (manager()._treeOf(this._window(name)).stackOf(this._window(name))) {
                this._window(name).activate(global.get_current_time());
                await sleep(900);
                await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
            }
        }
    }

    // Drop preview and swap highlight follow the corners of the target.
    async _highlightCorners(lookup) {
        const manager = () => lookup().stateObj._manager;
        const corners = actor => {
            const node = actor.get_theme_node();
            return [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT]
                .map(corner => node.get_border_radius(corner)).join();
        };
        this._window('A').activate(global.get_current_time());
        await sleep(900);
        // Round at the top, square at the bottom, like Brave.
        await this._open('R', '24', '0');
        this._window('A').activate(global.get_current_time());
        await sleep(2500);

        const [x, y, w, h] = this._rect('R');
        const [ax, ay, aw, ah] = this._rect('A');
        let seen = null;
        await this._drag([ax + aw / 2, ay + ah / 2], [x + w / 2, y + h / 2 + 30], Clutter.BUTTON_PRIMARY,
            async () => {
                seen = [corners(manager()._preview), corners(manager()._stackZone)];
                await this._screenshot('corners-drop');
                // Leave over the own tile so that nothing moves.
                this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), ax + aw / 2, ay + ah / 2);
                await sleep(500);
            });
        this._check(seen?.[0] === '24,24,0,0' && seen[1] === '24,24,0,0',
            'drop preview follows the corners of the target', `${seen}`);

        this._window('A').activate(global.get_current_time());
        await sleep(900);
        const [key] = [
            [Clutter.KEY_Left, 'left'], [Clutter.KEY_Right, 'right'],
            [Clutter.KEY_Up, 'up'], [Clutter.KEY_Down, 'down'],
        ].find(([, d]) => manager()._neighbourTile(this._window('A'), d) === this._window('R')) ?? [];
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_x);
        const own = corners(manager()._swapMode._highlight);
        if (key)
            await this._press(key);
        const other = corners(manager()._swapMode._highlight);
        await this._press(Clutter.KEY_Escape);
        this._check(!!key && own === '15,15,15,15' && other === '24,24,0,0',
            'swap highlight follows the corners of each window', `${own} then ${other}`);
        this._window('R').delete(global.get_current_time());
        await sleep(1500);
    }

    // Dragging over a window offers to stack the two.
    async _stackByDrag(area, lookup) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const manager = () => lookup().stateObj._manager;
        const tree = () => manager()._treeOf(this._window('A'));
        const middle = t => {
            const [x, y, w, h] = this._rect(t);
            return [x + w / 2, y + 30 + (h - 60) / 2 + 30];
        };
        const band = t => {
            const [x, y, w] = this._rect(t);
            return [x + w / 2, y + 25];
        };
        let seen = null;
        const look = async name => {
            const zone = manager()._stackZone;
            seen = {
                zone: !!zone?.visible,
                label: manager()._preview?.child.text,
            };
            await this._screenshot(name);
        };

        this._window('A').activate(global.get_current_time());
        await sleep(900);
        const a = this._rect('A');
        const b = this._rect('B');
        await this._drag(middle('A'), middle('B'), Clutter.BUTTON_PRIMARY, () => look('offer'));
        this._check(seen.zone && seen.label === 'Swap' && same(this._rect('A'), b) && same(this._rect('B'), a),
            'over the middle: stacking is offered, dropping swaps', `${JSON.stringify(seen)} ${this._dump('A', 'B')}`);
        this._check(!manager()._stackZone && !manager()._preview, 'the offer goes away after the drop');

        await this._drag(middle('A'), band('B'), Clutter.BUTTON_PRIMARY, () => look('stack-drop'));
        await sleep(600);
        this._check(seen.label === 'Stack' && tree().stackOf(this._window('A'))?.items.length === 2 &&
            tree().sameLeaf(this._window('A'), this._window('B')),
        'dropping on the band stacks the two windows', `${JSON.stringify(seen)} ${this._dump('A', 'B')}`);

        await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
        this._check(!tree().stackOf(this._window('A')) && this._fills(area, 'A', 'B', 'D'),
            'the new stack can be dissolved', this._dump('A', 'B', 'D'));
    }

    // Super+X chooses a window to swap with.
    async _swapping(lookup) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const manager = () => lookup().stateObj._manager;
        const quick = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        this._check(quick.get_strv('toggle-quick-settings').includes('<Super>s'),
            'Quick Settings keep Super+S', `${quick.get_strv('toggle-quick-settings')}`);

        const focused = () => global.display.focus_window?.get_title();
        this._window('A').activate(global.get_current_time());
        await sleep(900);
        // Any direction with a neighbour will do.
        const [key, direction] = [
            [Clutter.KEY_Left, 'left'], [Clutter.KEY_Right, 'right'],
            [Clutter.KEY_Up, 'up'], [Clutter.KEY_Down, 'down'],
        ].find(([, d]) => manager()._neighbourTile(this._window('A'), d));
        const other = manager()._neighbourTile(this._window('A'), direction).get_title();
        const a = this._rect('A');
        const b = this._rect(other);

        await this._press(Clutter.KEY_Super_L, Clutter.KEY_x);
        await this._press(key);
        await this._screenshot('swap');
        await this._press(Clutter.KEY_Escape);
        this._check(!manager()._swapMode.window && same(this._rect('A'), a) && focused() === 'A',
            'Escape cancels the swap', this._dump('A', other));

        for (const [confirm, name] of [[Clutter.KEY_Return, 'Enter'], [Clutter.KEY_x, 'X']]) {
            const from = this._rect('A');
            const toward = ['left', 'right', 'up', 'down']
                .find(d => manager()._neighbourTile(this._window('A'), d)?.get_title() === other);
            const keys = {left: Clutter.KEY_Left, right: Clutter.KEY_Right, up: Clutter.KEY_Up, down: Clutter.KEY_Down};
            const to = this._rect(other);
            await this._press(Clutter.KEY_Super_L, Clutter.KEY_x);
            await this._press(keys[toward]);
            await this._press(confirm);
            await sleep(600);
            this._check(same(this._rect('A'), to) && same(this._rect(other), from) && focused() === 'A',
                `${name} swaps the two windows`, `${this._dump('A', other)} were ${from} ${to}`);
        }
        this._check(same(this._rect('A'), a) && same(this._rect(other), b), 'swapped back again');
    }

    // Super+Ctrl+Arrows resize without entering a mode.
    async _directResize(area, lookup) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const manager = () => lookup().stateObj._manager;
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        const accelerators = wm.get_strv('switch-to-workspace-right');
        this._check(same(accelerators, wm.get_default_value('switch-to-workspace-right').deepUnpack()),
            'workspace shortcuts are left alone', `${accelerators}`);

        const titles = ['A', 'B', 'D'];
        const press = key => this._press(Clutter.KEY_Super_L, Clutter.KEY_Control_L, key);
        const near = (a, b) => Math.abs(a - b) <= 2;
        const focus = async t => {
            this._window(t).activate(global.get_current_time());
            await sleep(900);
        };
        // `index` is 0 for horizontal and 1 for vertical.
        const check = async (index, forward, backward) => {
            const full = index === 0 ? area.width : area.height;
            const end = index === 0 ? area.x + area.width : area.y + area.height;
            for (const title of titles) {
                const rect = this._rect(title);
                if (rect[index + 2] >= full - 20)
                    continue;
                // A window touching the far end of the screen is on that side.
                const atEnd = rect[index] + rect[index + 2] > end - 20;
                const [grow, shrink] = atEnd ? [backward, forward] : [forward, backward];
                await focus(title);
                await press(grow[0]);
                const grown = this._rect(title)[index + 2];
                await press(shrink[0]);
                this._check(near(grown, rect[index + 2] + 40) &&
                    near(this._rect(title)[index + 2], rect[index + 2]),
                `${title} on the ${atEnd ? 'far' : 'near'} side: ${grow[1]} grows, ${shrink[1]} shrinks`,
                `${rect[index + 2]} -> ${grown} -> ${this._rect(title)[index + 2]}`);
            }
        };
        await check(0, [Clutter.KEY_Right, 'Right'], [Clutter.KEY_Left, 'Left']);
        await check(1, [Clutter.KEY_Down, 'Down'], [Clutter.KEY_Up, 'Up']);

        await focus('A');
        manager().toggleFloating();
        await sleep(1200);
        const place = async x => {
            this._window('A').move_resize_frame(true, x, area.y + 20, 400, 300);
            await sleep(900);
        };
        await place(area.x + 20);
        await press(Clutter.KEY_Right);
        this._check(same(this._rect('A'), [area.x + 20, area.y + 20, 440, 300]),
            'floating on the left: Right grows', `${this._rect('A')}`);
        await place(area.x + area.width - 420);
        await press(Clutter.KEY_Left);
        this._check(same(this._rect('A'), [area.x + area.width - 460, area.y + 20, 440, 300]),
            'floating on the right: Left grows', `${this._rect('A')}`);
        await press(Clutter.KEY_Right);
        this._check(this._rect('A')[2] === 400, 'floating on the right: Right shrinks',
            `${this._rect('A')}`);
        manager().toggleFloating();
        await sleep(1200);
    }

    // The lock screen: still enabled, but deaf to the keyboard.
    async _lockScreen(lookup) {
        const manager = () => lookup().stateObj._manager;
        const registered = () => ['close-window', 'show-shortcuts', 'launch-terminal', 'toggle-tiling']
            // Removed bindings stay in the table, allowed in no mode.
            .filter(name => Main.wm._allowedKeybindings[name]);
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        const freed = () => !wm.get_strv('maximize').includes('<Super>Up');
        this._window('A').activate(global.get_current_time());
        await sleep(900);
        const rects = this._dump('A', 'B', 'D');
        const before = manager();
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_r);
        const inMode = !!manager()._resizeMode.window;

        Main.sessionMode.pushMode('unlock-dialog');
        await sleep(1500);
        this._check(manager() === before && inMode && !manager()._resizeMode.window,
            'locking keeps the extension and leaves resize mode');
        this._check(registered().length === 0 && freed(), 'no keybinding on the lock screen',
            `${registered()}`);
        this._check(!lookup().stateObj._panelIndicator.visible, 'no menu on the lock screen');
        const open = global.get_window_actors().length;
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_q);
        this._check(global.get_window_actors().length === open && !!this._window('A'),
            'Super+Q does nothing on the lock screen');

        Main.sessionMode.popMode('unlock-dialog');
        await sleep(1500);
        this._check(registered().length === 4 && freed() && lookup().stateObj._panelIndicator.visible,
            'keybindings and menu are back after unlocking', `${registered()}`);
        this._check(this._dump('A', 'B', 'D') === rects, 'the layout survives the lock screen',
            `${rects} -> ${this._dump('A', 'B', 'D')}`);
    }

    async _launchers(lookup) {
        const settings = lookup().stateObj.getSettings();
        const wasStarted = name =>
            GLib.file_test(`${GLib.getenv('SCOOCH_STARTED')}/${name}`, GLib.FileTest.EXISTS);
        const forget = name => GLib.unlink(`${GLib.getenv('SCOOCH_STARTED')}/${name}`);
        settings.set_string('terminal-app', 'scooch-test-terminal.desktop');

        for (const [name, key, label] of [
            ['terminal', Clutter.KEY_Return, 'Super+Enter'],
            ['browser', Clutter.KEY_b, 'Super+B'],
            ['files', Clutter.KEY_f, 'Super+F'],
        ]) {
            await this._press(Clutter.KEY_Super_L, key);
            this._check(wasStarted(name), `${label} opens the ${name}`);
            forget(name);
        }

        settings.set_boolean('tiling-enabled', false);
        await sleep(900);
        for (const [name, key] of [
            ['terminal', Clutter.KEY_Return], ['browser', Clutter.KEY_b], ['files', Clutter.KEY_f],
        ]) {
            await this._press(Clutter.KEY_Super_L, key);
            this._check(!wasStarted(name), `with Scooch off the ${name} shortcut does nothing`);
            Main.overview.hide();
            await sleep(600);
        }
        // Super+Y would turn tiling on again if it were still bound.
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_y);
        this._check(!settings.get_boolean('tiling-enabled'),
            'with Scooch off the tiling shortcuts do nothing');
        settings.set_boolean('tiling-enabled', true);
        await sleep(900);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_b);
        this._check(wasStarted('browser'), 'shortcuts work again once Scooch is on');
        forget('browser');

        await this._open('Q');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_q);
        this._check(!this._window('Q'), 'Super+Q closes the focused window');
        await this._open('Q');
        settings.set_boolean('tiling-enabled', false);
        await sleep(900);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_q);
        this._check(!!this._window('Q'), 'with Scooch off Super+Q does nothing');
        settings.set_boolean('tiling-enabled', true);
        this._window('Q').delete(global.get_current_time());
        await sleep(900);

        // The popup with all shortcuts.
        const popup = () => lookup().stateObj._popup;
        const texts = () => {
            const found = [];
            const walk = actor => {
                if (actor.text !== undefined)
                    found.push(actor.text);
                actor.get_children().forEach(walk);
            };
            walk(popup()._actor);
            return found;
        };
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_k);
        const shown = popup().visible ? texts() : [];
        this._check(['Super+K', 'Super+Enter', 'Super+Q', 'Super+Arrows', 'Super+Shift+Arrows',
            'Super+Ctrl+Arrows', 'Super+D', 'Super+X'].every(k => shown.includes(k)),
        'Super+K lists the shortcuts', shown.join(' | '));
        const panel = popup()._actor?.get_first_child();
        const monitor = Main.layoutManager.primaryMonitor;
        this._check(panel && panel.y >= 0 && panel.y + panel.height <= monitor.height &&
            panel.x >= 0 && panel.x + panel.width <= monitor.width, 'the list fits on the screen',
        `${panel?.x} ${panel?.y} ${panel?.width} ${panel?.height}`);
        await this._screenshot('help');
        await this._press(Clutter.KEY_Escape);
        this._check(!popup().visible, 'Escape closes it');

        // A light theme: the popup must take its colors.
        const css = Gio.File.new_for_path(`${GLib.getenv('XDG_DATA_HOME')}/light.css`);
        css.replace_contents('.modal-dialog { background-color: #e6e9ef; color: #4c4f69; }',
            null, false, Gio.FileCreateFlags.NONE, null);
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        theme.load_stylesheet(css);
        await sleep(600);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_k);
        const colors = () => {
            const dialog = popup()._actor.get_first_child();
            const label = dialog.get_first_child().get_child_at_index(1).get_child_at_index(1);
            const hex = c => [c.red, c.green, c.blue].map(v => v.toString(16).padStart(2, '0')).join('');
            return [hex(dialog.get_theme_node().get_background_color()),
                hex(label.get_theme_node().get_foreground_color())].join();
        };
        const seen = popup().visible ? colors() : '';
        this._check(seen === 'e6e9ef,4c4f69', 'the popup takes the colors of the theme', seen);
        await this._press(Clutter.KEY_Escape);
        theme.unload_stylesheet(css);
        await sleep(600);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_k);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_k);
        this._check(!popup().visible, 'Super+K closes it too');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_k);
        await this._click([40, 400]);
        this._check(!popup().visible, 'a click closes it');
        settings.set_boolean('tiling-enabled', false);
        await sleep(900);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_k);
        this._check(!popup().visible, 'with Scooch off Super+K does nothing');
        settings.set_boolean('tiling-enabled', true);
        await sleep(900);

        // Disabling the extension releases them too.
        Main.extensionManager.disableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_b);
        this._check(!wasStarted('browser'), 'no shortcut with the extension disabled');
        Main.overview.hide();
        Main.extensionManager.enableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        settings.reset('terminal-app');
        await sleep(900);
    }

    // The border must follow the corners each application draws.
    async _corners(manager) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const hint = () => manager()._decorations._hint;
        const radii = () => {
            const node = hint().get_theme_node();
            return [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT]
                .map(corner => node.get_border_radius(corner));
        };
        const measured = async (title, window) => {
            window.activate(global.get_current_time());
            await sleep(2500);
            const detected = manager()._corners.radiiFor(window);
            this._log(`INFO ${title}: class ${window.get_wm_class()} measured ${JSON.stringify(detected)} ` +
                `border ${hint().visible ? radii() : 'hidden'}`);
            await this._screenshot(`corners-${title}`);
            const r = window.get_frame_rect();
            this._log(`INFO ${title}: frame ${r.x} ${r.y} ${r.width} ${r.height}`);
            return detected;
        };
        const close = (value, expected) => value &&
            value.every((radius, i) => Math.abs(radius - expected[i]) <= 1);

        for (const [title, top, bottom] of [['R24', 24, 24], ['R8', 8, 0], ['R0', 0, 0]]) {
            await this._open(title, `${top}`, `${bottom}`);
            const value = await measured(title, this._window(title));
            const expected = [top, top, bottom, bottom];
            this._check(close(value, expected) &&
                same(radii(), value.map(r => r ? r + 3 : 0)),
            `border follows corners of radius ${top}/${bottom}`, `${value} ${radii()}`);
            this._window(title).delete(global.get_current_time());
            await sleep(900);
        }

        // Real applications, each with a throwaway profile.
        const profile = name => GLib.build_filenamev([GLib.getenv('HOME'), name]);
        const browsers = {
            firefox: ['firefox', '--no-remote', '--profile', profile('firefox'), 'about:blank'],
            brave: ['brave-origin-stable', `--user-data-dir=${profile('brave')}`,
                '--ozone-platform=wayland', '--no-first-run', '--password-store=basic', 'about:blank'],
        };
        for (const [name, argv] of Object.entries(browsers)) {
            if (!GLib.find_program_in_path(argv[0]))
                continue;
            GLib.mkdir_with_parents(profile(name), 0o700);
            // Skips the welcome window shown on the first start.
            if (name === 'brave')
                GLib.file_set_contents(`${profile(name)}/First Run`, '');
            const known = new Set(global.get_window_actors().map(a => a.meta_window));
            const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
            let window = null;
            for (let i = 0; i < 150 && !window; i++) {
                await sleep(100);
                window = global.get_window_actors().map(a => a.meta_window)
                    .find(w => !known.has(w) && w.get_window_type() === Meta.WindowType.NORMAL);
            }
            if (window) {
                await sleep(4000);
                const value = await measured(name, window);
                // Both round at least their top corners.
                this._check(!!value && hint().visible && value[0] >= 5 && value[1] >= 5,
                    `corners of ${name} measured`, `${value}`);
                window.delete(global.get_current_time());
            } else {
                this._log(`INFO ${name} did not open a window`);
            }
            await sleep(1000);
            process.force_exit();
        }
    }

    // Top bar menu, master switch, theme accent color and corners.
    async _panel(area, manager, lookup) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const settings = lookup().stateObj.getSettings();
        const indicator = () => lookup().stateObj._panelIndicator;
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        const items = () => indicator().menu._getMenuItems();
        const hint = () => manager()._decorations._hint;
        const border = () => {
            const node = hint().get_theme_node();
            const c = node.get_border_color(St.Side.TOP);
            return [[c.red, c.green, c.blue], node.get_border_radius(St.Corner.TOPLEFT),
                node.get_border_width(St.Side.TOP)];
        };

        this._check(Main.panel.statusArea['scooch@astolfisullaluna.it'] === indicator() &&
            indicator().visible, 'menu is in the top bar');

        this._window('A').activate(global.get_current_time());
        await sleep(900);
        await sleep(600);
        this._check(same(border().slice(1), [18, 3]), 'border radius follows the window corners',
            `${border()}`);
        await this._screenshot('corner');

        indicator().menu.open();
        await sleep(600);
        await this._screenshot('menu');
        const slider = items().find(i => i.slider);
        slider.slider.value = 0.5;
        await sleep(300);
        this._check(settings.get_int('inner-gap') === 32, 'slider changes the gap',
            `${settings.get_int('inner-gap')}`);
        settings.reset('inner-gap');
        await sleep(300);
        this._check(slider.slider.value === 0.125, 'slider follows the setting', `${slider.slider.value}`);

        // Click the master switch with the pointer, the menu must stay open.
        const master = items()[0];
        const [x, y] = master.get_transformed_position();
        const click = () => this._click([x + master.width / 2, y + master.height / 2]);
        await click();
        await sleep(900);
        this._check(!settings.get_boolean('tiling-enabled') && indicator().menu.isOpen,
            'master switch turns Scooch off, menu stays open');
        this._check(!this._fills(area, 'A', 'B', 'D') && !hint().visible,
            'windows restored and border hidden', this._dump('A', 'B', 'D'));
        this._check(wm.get_strv('maximize').includes('<Super>Up'), 'system shortcuts back while off');
        await click();
        await sleep(900);
        this._check(settings.get_boolean('tiling-enabled') && this._fills(area, 'A', 'B', 'D') &&
            !wm.get_strv('maximize').includes('<Super>Up'), 'master switch turns Scooch on again',
        this._dump('A', 'B', 'D'));
        indicator().menu.close();
        await sleep(600);

        // A theme with its own hardcoded accent.
        const css = Gio.File.new_for_path(`${GLib.getenv('XDG_DATA_HOME')}/accent.css`);
        css.replace_contents('.button.default { background-color: #94e2d5; }', null, false,
            Gio.FileCreateFlags.NONE, null);
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        theme.load_stylesheet(css);
        settings.set_boolean('auto-corner-radius', false);
        settings.set_int('window-corner-radius', 14);
        await sleep(600);
        this._window('B').activate(global.get_current_time());
        await sleep(900);
        this._check(same(border(), [[0x94, 0xe2, 0xd5], 17, 3]), 'border uses the theme accent',
            `${border()}`);
        await this._screenshot('border');
        theme.unload_stylesheet(css);
        settings.reset('window-corner-radius');
        settings.reset('auto-corner-radius');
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
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
        this._check(same(titles(), ['A']) && tabBars().length === 1 &&
            this._rect('A')[1] === tile[1] + 34 && this._rect('A')[3] === tile[3] - 34,
        'Super+D creates a stack', `${titles()} ${this._dump('A')} was ${tile}`);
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

        // Super+D again spreads the stack that B still owns.
        await focus('B');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
        this._check(tabBars().length === 0 && this._fills(area, 'A', 'B', 'D'),
            'Super+D dissolves the stack', this._dump('A', 'B', 'D'));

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
        // These tiles are shorter than the minimum height of the windows.
        const placed = t => {
            const target = manager()._windows.get(this._window(t)).target;
            return this._rect(t)[0] === target.x && this._rect(t)[1] === target.y;
        };
        this._check(placed('A') && placed('B'), 'windows too big for their tile are still placed',
            this._dump('A', 'B'));
        this._check(actor.scale_x === 1 && actor.scale_y === 1 &&
            actor.translation_x === 0 && actor.translation_y === 0 && hint().visible,
        'animation ends cleanly');
        settings.reset('animation-duration');

        // Keyboard resize mode, tiled windows. Pick one with a neighbour on
        // its right, then that neighbour.
        manager().toggleOrientation();
        await sleep(900);
        const end = area.x + area.width - 20;
        const names = ['A', 'B', 'D'];
        const leftmost = names.find(t => this._rect(t)[0] + this._rect(t)[2] < end);
        const rightmost = names.find(t => this._rect(t)[1] === this._rect(leftmost)[1] && t !== leftmost);
        this._log(`INFO resizing ${leftmost} and ${rightmost} of ${this._dump('A', 'B', 'D')}`);
        const near = (a, b) => Math.abs(a - b) <= 2;
        for (const [title, grow, shrink, side] of [
            [leftmost, Clutter.KEY_Right, Clutter.KEY_Left, 'left'],
            [rightmost, Clutter.KEY_Left, Clutter.KEY_Right, 'right'],
        ]) {
            await focus(title);
            const width = this._rect(title)[2];
            await this._press(Clutter.KEY_Super_L, Clutter.KEY_r);
            this._check(manager()._resizeMode.window === this._window(title),
                `Super+R enters resize mode (${side})`);
            await this._press(grow);
            await this._press(grow);
            await this._screenshot('resize');
            this._check(near(this._rect(title)[2], width + 80),
                `resize mode on the ${side}: the arrow away from the screen edge grows`,
                `${width} -> ${this._rect(title)[2]}`);
            await this._press(shrink);
            await this._press(shrink);
            this._check(near(this._rect(title)[2], width),
                `resize mode on the ${side}: the opposite arrow shrinks`,
                `${width} -> ${this._rect(title)[2]}`);
            await this._press(Clutter.KEY_Escape);
            this._check(!manager()._resizeMode.window && focused() === title,
                'Escape leaves resize mode', focused());
        }

        // A floating window in the middle keeps growing on the same side.
        await focus(leftmost);
        manager().toggleFloating();
        await sleep(1200);
        const x = area.x + (area.width - 400) / 2;
        this._window(leftmost).move_resize_frame(true, x, area.y + 100, 400, 300);
        await sleep(900);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_r);
        await this._press(Clutter.KEY_Right);
        await this._press(Clutter.KEY_l);
        await this._press(Clutter.KEY_Right);
        this._check(this._rect(leftmost)[0] === x && this._rect(leftmost)[2] === 520,
            'centred floating window keeps growing', `${this._rect(leftmost)}`);
        await this._press(Clutter.KEY_Left);
        this._check(this._rect(leftmost)[0] === x && this._rect(leftmost)[2] === 480,
            'and shrinks back on the same side', `${this._rect(leftmost)}`);
        await this._press(Clutter.KEY_Return);
        this._check(!manager()._resizeMode.window, 'Enter leaves resize mode');
        manager().toggleFloating();
        await sleep(1200);

        // Disabling with a stack leaves nothing behind.
        await focus('A');
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_d);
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

    async _open(title, ...args) {
        const script = GLib.getenv('SCOOCH_WINDOW');
        this._procs.push(Gio.Subprocess.new(['gjs', '-m', script, title, ...args], Gio.SubprocessFlags.NONE));
        for (let i = 0; i < 100 && !this._window(title); i++)
            await sleep(100);
        await sleep(700);
        this._window(title).activate(global.get_current_time());
        await sleep(300);
    }

    // Moving windows from a tiled monitor to one with tiling turned off.
    async _crossing() {
        const lookup = () => Main.extensionManager.lookup('scooch@astolfisullaluna.it');
        const manager = () => lookup().stateObj._manager;
        const primary = global.display.get_primary_monitor();
        const secondary = 1 - primary;
        const seat = global.stage.context.get_backend().get_default_seat();
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const area = m => global.workspace_manager.get_active_workspace().get_work_area_for_monitor(m);
        const monitor = t => this._window(t).get_monitor();
        const focus = async t => {
            this._window(t).activate(global.get_current_time());
            await sleep(900);
        };
        const right = () => this._press(Clutter.KEY_Super_L, Clutter.KEY_Shift_L, Clutter.KEY_Right);
        const dump = () => `${this._dump('A', 'B', 'C')} monitors ${['A', 'B', 'C'].map(monitor)}`;

        Main.extensionManager.enableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        manager().toggleMonitorTiling(secondary);
        // Two windows side by side on top, one across the bottom half.
        await this._open('A');
        await this._open('B');
        manager().toggleOrientation();
        await sleep(900);
        await focus('A');
        await this._open('C');
        this._log(`INFO layout ${dump()}`);
        const [left, other] = this._rect('A')[0] < this._rect('C')[0] ? ['A', 'C'] : ['C', 'A'];

        await focus(left);
        const before = this._rect(left);
        await right();
        this._check(this._rect(left)[0] > before[0] && monitor(left) === primary,
            'top left window swaps with the one on its right', dump());

        await right();
        const pane = area(primary);
        this._log(`INFO second press ${dump()}`);
        // Newer versions first give it the whole right half.
        if (monitor(left) === primary && this._rect(left)[3] === pane.height - 16)
            await right();
        this._check(monitor(left) === secondary, 'then it moves to the other monitor', dump());
        const r = this._rect(left);
        const second = area(secondary);
        this._check(r[0] >= second.x && r[0] + r[2] <= second.x + second.width,
            'and it stays there, inside the screen', `${dump()} area ${second.x} ${second.width}`);
        this._check(this._fills(area(primary), other, 'B'), 'the others fill the first monitor', dump());

        // And back: tiled again as soon as it is on the first monitor.
        await focus(left);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_Shift_L, Clutter.KEY_Left);
        this._check(monitor(left) === primary && this._fills(area(primary), left, other, 'B'),
            'moving it back tiles it again', dump());

        // Both ways with the second monitor tiled, with and without windows there.
        const left_ = () => this._press(Clutter.KEY_Super_L, Clutter.KEY_Shift_L, Clutter.KEY_Left);
        manager().toggleMonitorTiling(secondary);
        await sleep(900);
        for (const others of [[], ['D'], ['E']]) {
            for (const title of others) {
                await this._open(title);
                this._window(title).move_to_monitor(secondary);
                await sleep(1500);
            }
            const count = global.get_window_actors().map(a => a.meta_window)
                .filter(w => w.get_monitor() === secondary).length;
            await focus(left);
            for (let i = 0; i < 4 && monitor(left) === primary; i++)
                await right();
            this._check(monitor(left) === secondary, `tiled, ${count} there: sent to the second monitor`, dump());
            const trail = [];
            for (let i = 0; i < 4 && monitor(left) === secondary; i++) {
                await left_();
                trail.push(`${monitor(left)}:${this._rect(left)} focus=${global.display.focus_window?.get_title()}`);
            }
            await sleep(600);
            this._check(monitor(left) === primary, `tiled, ${count} there: and back again`, trail.join(' | '));
        }

        // Dragging with the mouse, both ways.
        this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const centre = t => {
            const [x, y, w, h] = this._rect(t);
            return [x + w / 2, y + h / 2];
        };
        await focus(left);
        for (let i = 0; i < 4 && monitor(left) === primary; i++)
            await right();
        const home = area(primary);
        await this._drag(centre(left), [home.x + 40, home.y + home.height / 4], Clutter.BUTTON_PRIMARY);
        await sleep(600);
        this._check(monitor(left) === primary && this._rect(left)[0] < home.x + home.width / 2,
            'dragged back from the second monitor', dump());
        const away = area(secondary);
        await this._drag(centre(left), [away.x + away.width / 2, away.y + away.height / 2],
            Clutter.BUTTON_PRIMARY);
        await sleep(600);
        this._check(monitor(left) === secondary, 'dragged to the second monitor', dump());

        // Swapping with a window on the other monitor.
        await focus(left);
        const across = ['left', 'right'].find(d => {
            const found = manager()._neighbourTile(this._window(left), d);
            return found && found.get_monitor() !== monitor(left);
        }) ?? 'left';
        const arrow = across === 'left' ? Clutter.KEY_Left : Clutter.KEY_Right;
        const home_ = monitor(left);
        await this._press(Clutter.KEY_Super_L, Clutter.KEY_x);
        for (let i = 0; i < 6 && manager()._swapMode._target?.get_monitor() === home_; i++)
            await this._press(arrow);
        const partner = manager()._swapMode._target;
        const mine = this._rect(left);
        const theirs = partner.get_frame_rect();
        const target = [theirs.x, theirs.y, theirs.width, theirs.height];
        await this._press(Clutter.KEY_Return);
        await sleep(900);
        const now = partner.get_frame_rect();
        this._check(monitor(left) !== home_ && partner.get_monitor() === home_ &&
            JSON.stringify(this._rect(left)) === JSON.stringify(target) &&
            JSON.stringify([now.x, now.y, now.width, now.height]) === JSON.stringify(mine),
        'swap across monitors', `${dump()} wanted ${target} and ${mine}`);

        // The same with the whole monitor, by the mouse or GNOME itself.
        this._window(other).move_to_monitor(secondary);
        await sleep(1500);
        this._check(monitor(other) === secondary, 'a window moved by other means stays too', dump());
        this._procs.forEach(p => p.force_exit());
    }

    // A secondary monitor that does not switch workspaces.
    async _monitors() {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const lookup = () => Main.extensionManager.lookup('scooch@astolfisullaluna.it');
        const manager = () => lookup().stateObj._manager;
        const primary = global.display.get_primary_monitor();
        const secondary = 1 - primary;
        const workspaces = global.workspace_manager;
        const area = monitor => workspaces.get_active_workspace().get_work_area_for_monitor(monitor);
        const focus = async t => {
            this._window(t).activate(global.get_current_time());
            await sleep(900);
        };

        const seat = global.stage.context.get_backend().get_default_seat();
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const toggle = () => this._press(Clutter.KEY_Super_L, Clutter.KEY_y);

        for (const title of ['B', 'C']) {
            await this._open(title);
            this._window(title).move_to_monitor(secondary);
            await sleep(500);
        }
        await this._open('A');
        this._window('A').move_to_monitor(primary);
        await sleep(500);
        const original = {B: this._rect('B'), C: this._rect('C')};

        Main.extensionManager.enableExtension('scooch@astolfisullaluna.it');
        await sleep(1800);
        const full = t => this._rect(t)[2] === area(this._window(t).get_monitor()).width - 16;
        const secondaryTiled = () => this._fills(area(secondary), 'B', 'C');
        const dump = () => `${this._dump('A', 'B', 'C')} was ${JSON.stringify(original)}`;
        this._check(this._window('B').is_on_all_workspaces() && secondaryTiled() && full('A'),
            'both monitors are tiled', dump());

        await focus('B');
        await toggle();
        this._check(same(this._rect('B'), original.B) && same(this._rect('C'), original.C) &&
            full('A') && manager().isActiveWorkspaceTiled(),
        'Super+Y on the secondary monitor only turns that one off', dump());

        workspaces.append_new_workspace(false, global.get_current_time());
        workspaces.get_workspace_by_index(1).activate(global.get_current_time());
        await sleep(900);
        await this._open('D');
        this._check(!secondaryTiled() && full('D'),
            'secondary stays off on another workspace', `${dump()} ${this._dump('D')}`);

        await focus('B');
        await toggle();
        this._check(secondaryTiled(), 'Super+Y turns the secondary on again', dump());

        await focus('D');
        await toggle();
        this._check(!manager().isActiveWorkspaceTiled() && !full('D') && secondaryTiled(),
            'turning a workspace off leaves the secondary tiled', `${dump()} ${this._dump('D')}`);

        workspaces.get_workspace_by_index(0).activate(global.get_current_time());
        await sleep(900);
        this._check(secondaryTiled() && full('A') && manager().isActiveWorkspaceTiled(),
            'switching workspace keeps both as they were', dump());

        const indicator = lookup().stateObj._panelIndicator;
        const item = indicator._monitorItems.get(secondary);
        this._check(item?.label.text === 'Tile secondary monitor' && item.state,
            'menu has a switch for the secondary monitor');
        item.toggle();
        await sleep(1200);
        this._check(!item.state && same(this._rect('B'), original.B) && full('A'),
            'menu switch turns the secondary off', dump());
        item.toggle();
        await sleep(1200);
        this._check(item.state && secondaryTiled(), 'menu switch turns it on', dump());

        // Switches survive disabling, like they survive a new session.
        const settings = lookup().stateObj.getSettings();
        const restart = async () => {
            Main.extensionManager.disableExtension('scooch@astolfisullaluna.it');
            await sleep(1200);
            Main.extensionManager.enableExtension('scooch@astolfisullaluna.it');
            await sleep(1800);
        };
        item.toggle();
        await sleep(900);
        await focus('A');
        await toggle();
        await restart();
        this._check(!manager().isActiveWorkspaceTiled() && !manager().isMonitorTiled(secondary) &&
            same(this._rect('B'), original.B) && !full('A'),
        'workspace and monitor switches are remembered', dump());
        this._log(`INFO stored ${settings.get_value('workspace-tiling').print(false)} ` +
            `${settings.get_value('monitor-tiling').print(false)}`);
        await toggle();
        manager().toggleMonitorTiling(secondary);
        await restart();
        this._check(manager().isActiveWorkspaceTiled() && secondaryTiled() && full('A'),
            'switching back on is remembered too', dump());

        // Removing a workspace in the middle moves the later choices down.
        settings.set_value('workspace-tiling', new GLib.Variant('a{sb}', {2: false}));
        await sleep(600);
        await this._open('E');
        this._window('E').change_workspace_by_index(2, true);
        await sleep(900);
        this._window('D').delete(global.get_current_time());
        await sleep(2000);
        const stored = settings.get_value('workspace-tiling').deepUnpack();
        this._check(this._window('E').get_workspace().index() === 1 && same(stored, {1: false}),
            'choices follow their workspace',
            `${this._window('E').get_workspace().index()} ${JSON.stringify(stored)}`);
        this._window('E').delete(global.get_current_time());
        await sleep(2000);
        this._check(same(settings.get_value('workspace-tiling').deepUnpack(), {1: false}),
            'choices stay when the last workspace is removed',
            settings.get_value('workspace-tiling').print(false));

        Main.extensionManager.disableExtension('scooch@astolfisullaluna.it');
        await sleep(1500);
        this._check(same(this._rect('B'), original.B) && same(this._rect('C'), original.C),
            'disable restores the secondary monitor', dump());
        this._procs.forEach(p => p.force_exit());
    }

    async _run() {
        this._procs = [];
        await sleep(2000);
        Main.overview.hide();
        await sleep(1000);
        if (GLib.getenv('SCOOCH_SCENARIO') === 'crossing') {
            await this._crossing();
            return;
        }
        if (GLib.getenv('SCOOCH_SCENARIO') === 'monitors') {
            await this._monitors();
            return;
        }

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

        const indicator = () => lookup().stateObj._quickToggle._toggle.checked;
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
        await this._panel(area, manager, lookup);
        await this._corners(manager);
        await this._launchers(lookup);
        await this._lockScreen(lookup);
        await this._directResize(area, lookup);
        await this._swapping(lookup);
        await this._stackByDrag(area, lookup);
        await this._highlightCorners(lookup);
        await this._themedStacks(lookup);
        await this._unstackByTab(area, lookup);
        await this._halves(area, lookup);

        Main.extensionManager.openExtensionPrefs('scooch@astolfisullaluna.it', '', {});
        await sleep(4000);
        const prefs = global.get_window_actors().map(a => a.meta_window)
            .find(win => !['A', 'B', 'D'].includes(win.get_title()));
        this._check(!!prefs, 'preferences window opens');
        this._log(`INFO preferences title: ${prefs?.get_title()}`);

        this._procs.forEach(p => p.force_exit());
    }
}
