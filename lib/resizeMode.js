// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Modal keyboard resizing, like the resize mode of COSMIC.
//
// Arrows (or H J K L) pick the edge of the window to move, which grows or
// shrinks the window. Shift reverses the current direction, R switches between
// grow and shrink, Escape or Enter leave the mode.

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const EDGES = new Map([
    [Clutter.KEY_Left, 'left'], [Clutter.KEY_h, 'left'],
    [Clutter.KEY_Right, 'right'], [Clutter.KEY_l, 'right'],
    [Clutter.KEY_Up, 'top'], [Clutter.KEY_k, 'top'],
    [Clutter.KEY_Down, 'bottom'], [Clutter.KEY_j, 'bottom'],
]);
const EXIT_KEYS = new Set([Clutter.KEY_Escape, Clutter.KEY_Return, Clutter.KEY_KP_Enter]);

export class ResizeMode {
    // `resize(window, edge, amount)` performs one step, a positive amount
    // makes the window bigger.
    constructor(settings, resize, onChanged) {
        this._settings = settings;
        this._resize = resize;
        this._onChanged = onChanged;
        this._actor = null;
        this._grab = null;
        // The focus window is unset while the mode holds the keyboard.
        this.window = null;
    }

    start(window, grow) {
        if (this.window)
            return;

        this._actor = new St.Widget({reactive: true, can_focus: true});
        this._label = new St.Label({style_class: 'osd-window scooch-resize-label'});
        this._actor.add_child(this._label);
        Main.layoutManager.uiGroup.add_child(this._actor);

        this._grab = Main.pushModal(this._actor, {actionMode: Shell.ActionMode.NONE});
        this._actor.grab_key_focus();

        this.window = window;
        this._grow = grow;
        this._updateLabel();
        window.connectObject(
            'unmanaging', () => this.stop(),
            'notify::minimized', () => this.stop(),
            this._actor);

        this._actor.connect('key-press-event', (_a, event) => this._onKeyPress(event));
        this._actor.connect('button-press-event', () => {
            this.stop();
            return Clutter.EVENT_STOP;
        });
        this._onChanged();
    }

    stop() {
        if (!this.window)
            return;
        const window = this.window;
        this.window = null;
        Main.popModal(this._grab);
        this._grab = null;
        window.disconnectObject(this._actor);
        this._actor.destroy();
        this._actor = null;
        this._label = null;
        this._onChanged();
    }

    _onKeyPress(event) {
        const symbol = event.get_key_symbol();
        // With Shift held letters arrive upper case.
        const key = symbol >= Clutter.KEY_A && symbol <= Clutter.KEY_Z
            ? symbol - Clutter.KEY_A + Clutter.KEY_a
            : symbol;
        const shift = (event.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0;

        if (EXIT_KEYS.has(key)) {
            this.stop();
        } else if (key === Clutter.KEY_r) {
            this._grow = !this._grow;
            this._updateLabel();
        } else if (EDGES.has(key)) {
            const step = this._settings.get_int('resize-step');
            this._resize(this.window, EDGES.get(key), this._grow !== shift ? step : -step);
            this._onChanged();
        }
        return Clutter.EVENT_STOP;
    }

    _updateLabel() {
        this._label.text = `${this._grow ? 'Grow' : 'Shrink'} window   ` +
            'Arrows: edge   R: grow/shrink   Esc: done';
        const monitor = Main.layoutManager.monitors[this.window.get_monitor()];
        const [, width] = this._label.get_preferred_width(-1);
        this._label.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(monitor.y + monitor.height * 0.8));
    }
}
