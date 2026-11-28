// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Base of the keyboard modes: holds the keyboard, shows instructions and
// leaves on Escape or a mouse click. Subclasses handle the other keys.

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const DIRECTIONS = new Map([
    [Clutter.KEY_Left, 'left'], [Clutter.KEY_h, 'left'],
    [Clutter.KEY_Right, 'right'], [Clutter.KEY_l, 'right'],
    [Clutter.KEY_Up, 'up'], [Clutter.KEY_k, 'up'],
    [Clutter.KEY_Down, 'down'], [Clutter.KEY_j, 'down'],
]);
export const CONFIRM_KEYS = new Set([Clutter.KEY_Return, Clutter.KEY_KP_Enter]);

export class ModalMode {
    constructor(instructions, onChanged) {
        this._instructions = instructions;
        this._onChanged = onChanged;
        this._actor = null;
        this._grab = null;
        // The focus window is unset while the mode holds the keyboard.
        this.window = null;
    }

    start(window) {
        if (this.window)
            return;

        this._actor = new St.Widget({reactive: true, can_focus: true});
        const label = new St.Label({
            style_class: 'osd-window scooch-mode-label',
            text: this._instructions,
        });
        this._actor.add_child(label);
        Main.layoutManager.uiGroup.add_child(this._actor);

        this._grab = Main.pushModal(this._actor, {actionMode: Shell.ActionMode.NONE});
        this._actor.grab_key_focus();

        this.window = window;
        const monitor = Main.layoutManager.monitors[window.get_monitor()];
        const [, width] = label.get_preferred_width(-1);
        label.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(monitor.y + monitor.height * 0.8));
        window.connectObject(
            'unmanaging', () => this.stop(),
            'notify::minimized', () => this.stop(),
            this._actor);

        this._actor.connect('key-press-event', (_a, event) => this._handleKey(event));
        this._actor.connect('button-press-event', () => {
            this.stop();
            return Clutter.EVENT_STOP;
        });
        this._onStart();
        this._onChanged();
    }

    stop() {
        if (!this.window)
            return;
        const window = this.window;
        this.window = null;
        this._onStop();
        Main.popModal(this._grab);
        this._grab = null;
        window.disconnectObject(this._actor);
        this._actor.destroy();
        this._actor = null;
        this._onChanged();
    }

    _handleKey(event) {
        const symbol = event.get_key_symbol();
        // With Shift or Caps Lock letters arrive upper case.
        const key = symbol >= Clutter.KEY_A && symbol <= Clutter.KEY_Z
            ? symbol - Clutter.KEY_A + Clutter.KEY_a
            : symbol;

        if (key === Clutter.KEY_Escape)
            this.stop();
        else
            this._onKey(key);
        return Clutter.EVENT_STOP;
    }

    _onStart() {}

    _onStop() {}

    _onKey() {}
}
