// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Modal window swapping, like the swap mode of COSMIC.
//
// Arrows (or H J K L) choose another tile, which is highlighted. Enter or X
// swap the two, Escape or a mouse click cancel.

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {accentColor} from './accent.js';
import {CONFIRM_KEYS, DIRECTIONS, ModalMode} from './modalMode.js';

export class SwapMode extends ModalMode {
    // `neighbour(window, direction)` returns the window of the next tile,
    // `tileRect(window)` its area, `radii(window)` its corner radii and
    // `swap(a, b)` exchanges two tiles.
    constructor({neighbour, tileRect, radii, swap}, onChanged) {
        super('Swap window   Arrows: choose   Enter: swap   Esc: cancel', onChanged);
        this._neighbour = neighbour;
        this._tileRect = tileRect;
        this._radii = radii;
        this._swap = swap;
        this._target = null;
        this._highlight = null;
    }

    // A window that is closed can no longer be the target.
    forget(window) {
        if (this.window && this._target === window)
            this._select(this.window);
    }

    // Redraws the highlight, for example once the corners have been measured.
    refresh() {
        if (this.window)
            this._select(this._target);
    }

    _onStart() {
        this._highlight = new St.Widget({style_class: 'scooch-preview'});
        Main.layoutManager.uiGroup.add_child(this._highlight);
        // Under the instructions.
        Main.layoutManager.uiGroup.set_child_below_sibling(this._highlight, this._actor);
        this._select(this.window);
    }

    _onStop() {
        this._highlight.destroy();
        this._highlight = null;
        this._target = null;
    }

    _onKey(key) {
        if (DIRECTIONS.has(key)) {
            const next = this._neighbour(this._target, DIRECTIONS.get(key));
            if (next)
                this._select(next);
        } else if (CONFIRM_KEYS.has(key) || key === Clutter.KEY_x) {
            const {window} = this;
            const target = this._target;
            // Give the focus back first, then rearrange.
            this.stop();
            if (target !== window)
                this._swap(window, target);
        }
    }

    _select(window) {
        this._target = window;
        const rect = this._tileRect(window);
        if (!rect)
            return;
        const corners = this._radii(window).map(r => `${r}px`).join(' ');
        this._highlight.style = `border-radius: ${corners}; ` +
            `border-color: ${accentColor()}; background-color: ${accentColor(0.25)};`;
        this._highlight.set_position(rect.x, rect.y);
        this._highlight.set_size(rect.width, rect.height);
    }
}
