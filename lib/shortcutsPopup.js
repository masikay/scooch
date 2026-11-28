// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Popup listing every keyboard shortcut. The keys are read from the settings,
// so that customized ones are shown correctly.

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {accentColor} from './accent.js';

const MODIFIERS = {'<super>': 'Super', '<control>': 'Ctrl', '<ctrl>': 'Ctrl',
    '<primary>': 'Ctrl', '<shift>': 'Shift', '<alt>': 'Alt'};
const KEYS = {left: '←', right: '→', up: '↑', down: '↓', return: 'Enter'};
const MODIFIER_KEYS = new Set([
    Clutter.KEY_Shift_L, Clutter.KEY_Shift_R, Clutter.KEY_Control_L, Clutter.KEY_Control_R,
    Clutter.KEY_Alt_L, Clutter.KEY_Alt_R, Clutter.KEY_Super_L, Clutter.KEY_Super_R,
    Clutter.KEY_Meta_L, Clutter.KEY_Meta_R,
]);

// Columns of sections of [setting or fixed keys, description]. A setting
// ending in '-*' stands for the four directions.
const COLUMNS = [
    [
        ['Applications', [
            ['launch-terminal', 'Terminal'],
            ['launch-browser', 'Web browser'],
            ['launch-files', 'File manager'],
        ]],
        ['Windows', [
            ['close-window', 'Close the window'],
            ['toggle-floating', 'Floating on or off'],
            ['focus-*', 'Move the focus'],
            ['move-*', 'Move the window'],
            ['resize-*', 'Resize the window'],
        ]],
        ['Mouse', [
            [['Super+drag'], 'Move a window'],
            [['Super+middle drag'], 'Resize a window'],
            [['Drag a tab'], 'Take a window out of a stack'],
        ]],
    ],
    [
        ['Tiling', [
            ['toggle-tiling', 'Tiling on or off'],
            ['toggle-orientation', 'Change the split orientation'],
            ['toggle-stack', 'Stack or unstack'],
            ['resize-mode', 'Resize mode'],
            ['swap-windows', 'Swap mode'],
        ]],
        ['In resize and swap mode', [
            [['Arrows or H J K L'], 'Resize, or choose a window'],
            [['Enter'], 'Done, or swap'],
            [['Esc'], 'Leave'],
        ]],
        ['Help', [
            ['show-shortcuts', 'Show this list'],
        ]],
    ],
];

// '<Super><Control>Left' becomes 'Super+Ctrl+←'.
function format(accelerator) {
    const modifiers = (accelerator.match(/<[^>]+>/g) ?? [])
        .map(m => MODIFIERS[m.toLowerCase()] ?? m.slice(1, -1));
    const key = accelerator.replace(/<[^>]+>/g, '');
    const name = KEYS[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key);
    return [...modifiers, name].join('+');
}

export class ShortcutsPopup {
    constructor(settings) {
        this._settings = settings;
        this._actor = null;
        this._grab = null;
    }

    get visible() {
        return !!this._actor;
    }

    open() {
        if (this._actor)
            return;

        const monitor = Main.layoutManager.monitors[
            global.display.focus_window?.get_monitor() ?? global.display.get_current_monitor()];

        // Covers the screen, so that a click anywhere closes the popup.
        this._actor = new St.Widget({reactive: true, can_focus: true});
        this._actor.set_size(global.stage.width, global.stage.height);
        const panel = this._buildPanel();
        this._actor.add_child(panel);
        Main.layoutManager.uiGroup.add_child(this._actor);

        const [, width] = panel.get_preferred_width(-1);
        const [, height] = panel.get_preferred_height(width);
        panel.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(monitor.y + (monitor.height - height) / 2));

        this._grab = Main.pushModal(this._actor, {actionMode: Shell.ActionMode.NONE});
        this._actor.grab_key_focus();
        // Any key closes, except modifiers: Super is the first half of the
        // shortcut that opened the popup.
        this._actor.connect('key-press-event', (_actor, event) => {
            if (!MODIFIER_KEYS.has(event.get_key_symbol()))
                this.close();
            return Clutter.EVENT_STOP;
        });
        this._actor.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
    }

    close() {
        if (!this._actor)
            return;
        Main.popModal(this._grab);
        this._grab = null;
        this._actor.destroy();
        this._actor = null;
    }

    _keysFor(setting) {
        if (Array.isArray(setting))
            return setting[0];

        if (!setting.endsWith('-*'))
            return this._settings.get_strv(setting).map(format).join(', ') || 'Not set';

        const all = ['left', 'right', 'up', 'down'].map(direction =>
            this._settings.get_strv(setting.replace('*', direction))[0] ?? '');
        // The usual case: the arrows with the same modifiers.
        const prefixes = new Set(all.map(a => a.replace(/(Left|Right|Up|Down)$/, '')));
        const arrows = all.every(a => /(Left|Right|Up|Down)$/.test(a));
        if (arrows && prefixes.size === 1)
            return format(`${[...prefixes][0]}Arrows`);
        return all.filter(Boolean).map(format).join(', ');
    }

    _buildPanel() {
        // Background and text colors are those of the theme's dialogs.
        const panel = new St.BoxLayout({style_class: 'modal-dialog scooch-help'});
        for (const sections of COLUMNS) {
            const column = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'scooch-help-column',
            });
            for (const [title, rows] of sections) {
                column.add_child(new St.Label({
                    text: title,
                    style_class: 'scooch-help-title',
                    style: `color: ${accentColor()};`,
                }));
                for (const [setting, description] of rows) {
                    const row = new St.BoxLayout({style_class: 'scooch-help-row'});
                    row.add_child(new St.Label({
                        text: this._keysFor(setting),
                        style_class: 'scooch-help-keys',
                    }));
                    row.add_child(new St.Label({text: description}));
                    column.add_child(row);
                }
            }
            panel.add_child(column);
        }
        return panel;
    }
}
