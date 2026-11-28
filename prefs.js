// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Preferences window.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class ScoochPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const tiling = new Adw.PreferencesGroup({title: 'Tiling'});
        page.add(tiling);
        this._addSwitch(tiling, settings, 'tiling-enabled', 'Enable Scooch',
            'When off, windows are left alone and no Scooch shortcut is active');
        this._addSwitch(tiling, settings, 'tile-by-default',
            'Tile workspaces by default',
            'Each workspace can still be toggled on its own');
        this._addSwitch(tiling, settings, 'float-above',
            'Keep floating windows on top', null);
        this._addSpin(tiling, settings, 'inner-gap', 'Gap between windows');
        this._addSpin(tiling, settings, 'outer-gap', 'Gap around the screen edges');

        const appearance = new Adw.PreferencesGroup({title: 'Appearance'});
        page.add(appearance);
        this._addSwitch(appearance, settings, 'show-panel-indicator',
            'Show the menu in the top bar', null);
        this._addSwitch(appearance, settings, 'active-hint',
            'Highlight the active window', 'Border in the accent color of the theme');
        this._addSwitch(appearance, settings, 'auto-corner-radius',
            'Detect the corner radius',
            'Measure the corners of each window');
        this._addSpin(appearance, settings, 'window-corner-radius',
            'Fixed corner radius, without detection', 0, 32);
        this._addSpin(appearance, settings, 'active-hint-width', 'Border width', 1, 10);
        this._addSwitch(appearance, settings, 'animations', 'Animate windows',
            'Also requires the system animations to be enabled');
        this._addSpin(appearance, settings, 'animation-duration',
            'Animation duration (ms)', 50, 1000, 10);
        this._addSpin(appearance, settings, 'resize-step', 'Keyboard resize step', 5, 200, 5);

        const exceptions = new Adw.PreferencesGroup({
            title: 'Floating exceptions',
            description: 'Comma separated window classes (application IDs) that are never tiled',
        });
        page.add(exceptions);
        const entry = new Adw.EntryRow({title: 'Window classes', show_apply_button: true});
        entry.text = settings.get_strv('floating-wm-classes').join(', ');
        entry.connect('apply', () => {
            const classes = entry.text.split(',').map(s => s.trim()).filter(Boolean);
            settings.set_strv('floating-wm-classes', classes);
        });
        exceptions.add(entry);

        const apps = new Adw.PreferencesGroup({title: 'Applications'});
        page.add(apps);
        this._addTerminalRow(apps, settings);

        const shortcuts = new Adw.PreferencesGroup({title: 'Keyboard shortcuts'});
        page.add(shortcuts);
        this._addSwitch(shortcuts, settings, 'override-system-shortcuts',
            'Override conflicting system shortcuts',
            'The system shortcuts are restored when the extension is disabled');

        for (const [key, title] of [
            ['show-shortcuts', 'Show all shortcuts'],
            ['launch-terminal', 'Open the terminal'],
            ['launch-browser', 'Open the web browser'],
            ['launch-files', 'Open the file manager'],
            ['close-window', 'Close the window'],
            ['toggle-tiling', 'Toggle tiling on the workspace'],
            ['toggle-floating', 'Toggle floating for the window'],
            ['toggle-orientation', 'Toggle split orientation'],
            ['toggle-stack', 'Stack or unstack windows'],
            ['resize-left', 'Resize towards the left'],
            ['resize-right', 'Resize towards the right'],
            ['resize-up', 'Resize upwards'],
            ['resize-down', 'Resize downwards'],
            ['resize-mode', 'Resize mode'],
            ['swap-windows', 'Swap mode'],
            ['focus-left', 'Focus left'],
            ['focus-right', 'Focus right'],
            ['focus-up', 'Focus up'],
            ['focus-down', 'Focus down'],
            ['move-left', 'Move window left'],
            ['move-right', 'Move window right'],
            ['move-up', 'Move window up'],
            ['move-down', 'Move window down'],
        ]) {
            const row = new Adw.ActionRow({title});
            row.add_suffix(new Gtk.ShortcutLabel({
                accelerator: settings.get_strv(key)[0] ?? '',
                disabled_text: 'Disabled',
                valign: Gtk.Align.CENTER,
            }));
            shortcuts.add(row);
        }
    }

    _addTerminalRow(group, settings) {
        const terminals = Gio.AppInfo.get_all()
            .filter(app => app.get_categories?.()?.split(';').includes('TerminalEmulator'));
        const ids = ['', ...terminals.map(app => app.get_id())];
        const row = new Adw.ComboRow({
            title: 'Terminal',
            model: Gtk.StringList.new(['Automatic', ...terminals.map(app => app.get_name())]),
        });
        row.selected = Math.max(ids.indexOf(settings.get_string('terminal-app')), 0);
        row.connect('notify::selected',
            () => settings.set_string('terminal-app', ids[row.selected]));
        group.add(row);
    }

    _addSwitch(group, settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle: subtitle ?? ''});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
    }

    _addSpin(group, settings, key, title, min = 0, max = 64, step = 1) {
        const row = Adw.SpinRow.new_with_range(min, max, step);
        row.title = title;
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
    }
}
