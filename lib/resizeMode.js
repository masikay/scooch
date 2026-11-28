// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Modal keyboard resizing, like the resize mode of COSMIC.
//
// Arrows (or H J K L) move the divider of the window in their direction, like
// Super+Ctrl+Arrows. Escape, Enter or a mouse click leave the mode.

import {CONFIRM_KEYS, DIRECTIONS, ModalMode} from './modalMode.js';

export class ResizeMode extends ModalMode {
    // `resize(window, direction)` performs one step.
    constructor(resize, onChanged) {
        super('Resize window   Arrows: move the divider   Esc: done', onChanged);
        this._resize = resize;
    }

    _onKey(key) {
        if (CONFIRM_KEYS.has(key)) {
            this.stop();
        } else if (DIRECTIONS.has(key)) {
            this._resize(this.window, DIRECTIONS.get(key));
            this._onChanged();
        }
    }
}
