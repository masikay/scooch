// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Frees the accelerators used by the extension from the system keybindings
// that would otherwise win over them, and puts them back afterwards.
//
// The original values are stored in our own settings before anything is
// changed, so they can be recovered even if the shell crashes.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SYSTEM_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
];
const BACKUP_KEY = 'shortcut-backup';

// '<Shift><Super>Left' and '<super><shift>left' are the same accelerator.
function normalize(accelerator) {
    const modifiers = (accelerator.match(/<[^>]+>/g) ?? [])
        .map(m => m.toLowerCase().replace('<primary>', '<control>').replace('<ctrl>', '<control>'))
        .sort();
    return modifiers.join('') + accelerator.replace(/<[^>]+>/g, '').toLowerCase();
}

function openSchema(schemaId) {
    const schema = Gio.SettingsSchemaSource.get_default().lookup(schemaId, true);
    return schema ? [schema, new Gio.Settings({settings_schema: schema})] : [null, null];
}

export function overrideSystemShortcuts(settings, keybindingNames) {
    restoreSystemShortcuts(settings);

    const wanted = new Set(keybindingNames
        .flatMap(name => settings.get_strv(name))
        .map(normalize));
    const backup = [];
    const changes = [];

    for (const schemaId of SYSTEM_SCHEMAS) {
        const [schema, system] = openSchema(schemaId);
        if (!schema)
            continue;

        for (const key of schema.list_keys()) {
            if (schema.get_key(key).get_value_type().dup_string() !== 'as')
                continue;

            const value = system.get_strv(key);
            const filtered = value.filter(a => !a || !wanted.has(normalize(a)));
            if (filtered.length === value.length)
                continue;

            // A null original means the user never changed the key.
            const original = system.get_user_value(key) ? value : null;
            backup.push({schemaId, key, original, written: filtered});
            changes.push([system, key, filtered]);
        }
    }

    settings.set_string(BACKUP_KEY, JSON.stringify(backup));
    for (const [system, key, value] of changes)
        system.set_strv(key, value);
}

export function restoreSystemShortcuts(settings) {
    const stored = settings.get_string(BACKUP_KEY);
    if (!stored)
        return;

    let backup = [];
    try {
        backup = JSON.parse(stored);
    } catch (error) {
        logError(error, 'scooch: invalid shortcut backup');
    }

    for (const {schemaId, key, original, written} of backup) {
        const [schema, system] = openSchema(schemaId);
        if (!schema?.has_key(key))
            continue;

        // Leave the key alone if the user changed it in the meantime.
        const current = new GLib.Variant('as', system.get_strv(key));
        if (!current.equal(new GLib.Variant('as', written)))
            continue;

        if (original)
            system.set_strv(key, original);
        else
            system.reset(key);
    }
    settings.reset(BACKUP_KEY);
}
