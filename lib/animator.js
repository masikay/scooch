// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Animates windows from their old geometry to the new one.
//
// Mutter applies the geometry on its own (on Wayland only once the client has
// redrawn), so the actor is transformed to look like it is still at the old
// place and then eased back to its real one.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Give up on windows that never change after a request.
const TIMEOUT_MS = 600;
const PROPERTIES = ['translation-x', 'translation-y', 'scale-x', 'scale-y'];

const sameRect = (a, b) =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export class Animator {
    // `onChanged` is called when an animation starts or ends.
    constructor(settings, onChanged) {
        this._settings = settings;
        this._onChanged = onChanged;
        this._pending = new Map();
        this._running = new Set();
    }

    isAnimating(window) {
        return this._pending.has(window) || this._running.has(window);
    }

    // Must be called right before the geometry of the window is changed.
    prepare(window) {
        const actor = window.get_compositor_private();
        if (!actor || !actor.mapped || window.minimized || Main.overview.visible ||
            !this._settings.get_boolean('animations') ||
            !St.Settings.get().enable_animations)
            return;

        // A request replacing one that has not started yet must animate from
        // the same place.
        const previous = this._pending.get(window);
        const from = previous?.from ?? this._visualRect(window, actor);
        const frame = previous?.frame ?? window.get_frame_rect();
        this._dropPending(window);

        const pending = {from, frame, laterId: 0};
        const changed = () => this._scheduleStart(window, pending);
        pending.signals = [
            window.connect('position-changed', changed),
            window.connect('size-changed', changed),
        ];
        pending.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIMEOUT_MS, () => {
            pending.timeoutId = 0;
            this._dropPending(window);
            this._onChanged();
            return GLib.SOURCE_REMOVE;
        });
        this._pending.set(window, pending);
        // The geometry may already have changed since the first request.
        if (previous && !sameRect(window.get_frame_rect(), frame))
            changed();
    }

    // Jumps to the final state.
    stop(window) {
        this._dropPending(window);
        if (!this._running.delete(window))
            return;

        const actor = window.get_compositor_private();
        if (!actor)
            return;
        PROPERTIES.forEach(property => actor.remove_transition(property));
        this._reset(actor);
    }

    destroy() {
        for (const window of [...this._pending.keys(), ...this._running])
            this.stop(window);
    }

    // Position and size are updated one after the other, wait for both.
    _scheduleStart(window, pending) {
        if (pending.laterId)
            return;
        pending.laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            pending.laterId = 0;
            this._start(window, pending);
            return GLib.SOURCE_REMOVE;
        });
    }

    _start(window, pending) {
        const actor = window.get_compositor_private();
        const frame = window.get_frame_rect();
        if (sameRect(frame, pending.frame))
            return;
        this._dropPending(window);
        if (!actor)
            return;

        if (this._running.has(window))
            PROPERTIES.forEach(property => actor.remove_transition(property));

        // The actor covers the buffer, which includes the window shadows.
        const buffer = window.get_buffer_rect();
        const {from} = pending;
        const scaleX = from.width / frame.width;
        const scaleY = from.height / frame.height;

        actor.set_pivot_point(0, 0);
        actor.scale_x = scaleX;
        actor.scale_y = scaleY;
        actor.translation_x = from.x - buffer.x - (frame.x - buffer.x) * scaleX;
        actor.translation_y = from.y - buffer.y - (frame.y - buffer.y) * scaleY;

        this._running.add(window);
        this._onChanged();
        actor.ease({
            translation_x: 0,
            translation_y: 0,
            scale_x: 1,
            scale_y: 1,
            duration: this._settings.get_int('animation-duration'),
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            // Also called when something else interrupts the animation.
            onStopped: finished => {
                this._running.delete(window);
                if (finished)
                    this._reset(actor);
                this._onChanged();
            },
        });
    }

    // Where the window currently appears, which differs while animating.
    _visualRect(window, actor) {
        const frame = window.get_frame_rect();
        if (!this._running.has(window))
            return {x: frame.x, y: frame.y, width: frame.width, height: frame.height};

        const buffer = window.get_buffer_rect();
        return {
            x: buffer.x + actor.translation_x + (frame.x - buffer.x) * actor.scale_x,
            y: buffer.y + actor.translation_y + (frame.y - buffer.y) * actor.scale_y,
            width: frame.width * actor.scale_x,
            height: frame.height * actor.scale_y,
        };
    }

    _reset(actor) {
        actor.translation_x = 0;
        actor.translation_y = 0;
        actor.scale_x = 1;
        actor.scale_y = 1;
    }

    _dropPending(window) {
        const pending = this._pending.get(window);
        if (!pending)
            return;
        pending.signals.forEach(id => window.disconnect(id));
        if (pending.timeoutId)
            GLib.source_remove(pending.timeoutId);
        if (pending.laterId)
            global.compositor.get_laters().remove(pending.laterId);
        this._pending.delete(window);
    }
}
