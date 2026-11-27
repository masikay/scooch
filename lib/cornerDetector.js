// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Finds out how round the corners of a window really are.
//
// Every toolkit draws its own corners and Wayland does not tell the radius, so
// the four corners of the window are painted off screen and measured from their
// transparency. This is asynchronous: callers get the last known value and are
// notified when a new one is ready.

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

// Side of the square painted at each corner, larger than any expected radius.
const SAMPLE = 40;
// Clients redraw at their own pace, some only seconds after opening, so the
// corners are measured several times after each change.
const DELAYS_MS = [200, 1000, 3000];

// A rounded corner of radius r leaves r² (1 - π/4) of its square empty.
const EMPTY_FRACTION = 1 - Math.PI / 4;

export class CornerDetector {
    constructor(onMeasured) {
        this._onMeasured = onMeasured;
        this._windows = new Map(); // window -> {size, radii, step, timeoutId}
        this._classes = new Map(); // wm class -> radii, for new windows
        this._destroyed = false;
    }

    // [topLeft, topRight, bottomRight, bottomLeft] in stage pixels, or null
    // while nothing is known yet.
    radiiFor(window) {
        let entry = this._windows.get(window);
        if (!entry) {
            this._windows.set(window, entry = {size: null, radii: null, step: 0, timeoutId: 0});
            window.connectObject('unmanaging', () => this._forget(window), this);
        }

        const frame = window.get_frame_rect();
        const size = `${frame.width}x${frame.height}`;
        if (entry.size !== size) {
            entry.size = size;
            entry.step = 0;
            this._schedule(window, entry);
        }
        return entry.radii ?? this._classes.get(window.get_wm_class()) ?? null;
    }

    // Measure again next time, the client may have changed its look.
    invalidate(window) {
        const entry = this._windows.get(window);
        if (entry)
            entry.size = null;
    }

    destroy() {
        this._destroyed = true;
        for (const window of [...this._windows.keys()])
            this._forget(window);
        this._classes.clear();
    }

    // Starts, or starts over, the series of measurements.
    _schedule(window, entry) {
        if (entry.timeoutId)
            GLib.source_remove(entry.timeoutId);
        entry.timeoutId = 0;
        if (entry.step >= DELAYS_MS.length)
            return;

        entry.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DELAYS_MS[entry.step], () => {
            entry.timeoutId = 0;
            entry.step++;
            this._measure(window, entry).catch(
                error => logError(error, 'scooch: cannot measure window corners'));
            this._schedule(window, entry);
            return GLib.SOURCE_REMOVE;
        });
    }

    _forget(window) {
        const entry = this._windows.get(window);
        if (!entry)
            return;
        if (entry.timeoutId)
            GLib.source_remove(entry.timeoutId);
        window.disconnectObject(this);
        this._windows.delete(window);
    }

    async _measure(window, entry) {
        const actor = window.get_compositor_private();
        // A transformed actor (animation in progress) would be painted askew.
        if (!actor?.mapped || window.minimized || actor.scale_x !== 1 || actor.scale_y !== 1 ||
            actor.translation_x !== 0 || actor.translation_y !== 0)
            return;

        const {x, y, width, height} = window.get_frame_rect();
        const side = Math.min(SAMPLE, Math.floor(width / 2), Math.floor(height / 2));
        const corners = [
            [x, y, false, false],
            [x + width - side, y, true, false],
            [x + width - side, y + height - side, true, true],
            [x, y + height - side, false, true],
        ];

        // Paint all corners before the first await, so they match each other.
        const textures = corners.map(([cx, cy]) => actor.paint_to_content(
            new Mtk.Rectangle({x: cx, y: cy, width: side, height: side}))?.get_texture());
        if (textures.some(texture => !texture))
            return;

        const radii = await Promise.all(textures.map(
            (texture, i) => this._cornerRadius(texture, side, corners[i][2], corners[i][3])));

        // Not drawn yet, or the window is gone or has changed meanwhile.
        const frame = window.get_compositor_private() ? window.get_frame_rect() : null;
        if (this._destroyed || this._windows.get(window) !== entry ||
            radii.includes(null) || frame?.width !== width || frame.height !== height)
            return;

        if (entry.radii?.every((radius, i) => radius === radii[i]))
            return;
        entry.radii = radii;
        this._classes.set(window.get_wm_class(), radii);
        this._onMeasured();
    }

    // `side` is the size of the sample in stage pixels. `right` and `bottom`
    // tell which corner it is.
    async _cornerRadius(texture, side, right, bottom) {
        const pixbuf = await this._readTexture(texture);
        if (!pixbuf.get_has_alpha())
            return 0;

        const width = pixbuf.get_width();
        const height = pixbuf.get_height();
        const stride = pixbuf.get_rowstride();
        const pixels = pixbuf.get_pixels();
        // Coordinates counted from the corner of the window inwards.
        const alpha = (i, j) => pixels[
            (bottom ? height - 1 - j : j) * stride +
            (right ? width - 1 - i : i) * 4 + 3];

        // Translucent windows are compared with their own opacity.
        const inside = alpha(width - 1, height - 1);
        if (inside < 16)
            return null;

        let empty = 0;
        for (let j = 0; j < height; j++) {
            for (let i = 0; i < width && alpha(i, j) < inside / 2; i++)
                empty++;
        }
        // The texture is larger than the sample on scaled monitors.
        const radius = Math.sqrt(empty / EMPTY_FRACTION) * side / width;
        return radius < side * 0.9 ? Math.round(radius) : null;
    }

    async _readTexture(texture) {
        const stream = Gio.MemoryOutputStream.new_resizable();
        await new Promise((resolve, reject) => {
            Shell.Screenshot.composite_to_stream(texture, 0, 0, -1, -1, 1,
                null, 0, 0, 1, stream, (_source, result) => {
                    try {
                        resolve(Shell.Screenshot.composite_to_stream_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                });
        });
        stream.close(null);
        return GdkPixbuf.Pixbuf.new_from_stream(
            Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null);
    }
}
