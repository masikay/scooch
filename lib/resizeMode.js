// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Modal keyboard resizing, like the resize mode of COSMIC.
//
// Arrows (or H J K L) move the divider of the window in their direction, like
// Super+Ctrl+Arrows. Escape, Enter or a mouse click leave the mode.

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DIRECTIONS = new Map([
    [Clutter.KEY_Left, 'left'], [Clutter.KEY_h, 'left'],
    [Clutter.KEY_Right, 'right'], [Clutter.KEY_l, 'right'],
    [Clutter.KEY_Up, 'up'], [Clutter.KEY_k, 'up'],
    [Clutter.KEY_Down, 'down'], [Clutter.KEY_j, 'down'],
]);
const EXIT_KEYS = new Set([Clutter.KEY_Escape, Clutter.KEY_Return, Clutter.KEY_KP_Enter]);

export class ResizeMode {
    // `resize(window, direction)` performs one step.
    constructor(resize, onChanged) {
        this._resize = resize;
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
        this._label = new St.Label({style_class: 'osd-window scooch-resize-label'});
        this._actor.add_child(this._label);
        Main.layoutManager.uiGroup.add_child(this._actor);

        this._grab = Main.pushModal(this._actor, {actionMode: Shell.ActionMode.NONE});
        this._actor.grab_key_focus();

        this.window = window;
        this._showLabel();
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
        // With Shift or Caps Lock letters arrive upper case.
        const key = symbol >= Clutter.KEY_A && symbol <= Clutter.KEY_Z
            ? symbol - Clutter.KEY_A + Clutter.KEY_a
            : symbol;

        if (EXIT_KEYS.has(key)) {
            this.stop();
        } else if (DIRECTIONS.has(key)) {
            this._resize(this.window, DIRECTIONS.get(key));
            this._onChanged();
        }
        return Clutter.EVENT_STOP;
    }

    _showLabel() {
        this._label.text = 'Resize window   Arrows: move the divider   Esc: done';
        const monitor = Main.layoutManager.monitors[this.window.get_monitor()];
        const [, width] = this._label.get_preferred_width(-1);
        this._label.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(monitor.y + monitor.height * 0.8));
    }
}
