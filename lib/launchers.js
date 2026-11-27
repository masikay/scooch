// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Opens the default terminal, web browser and file manager.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Tried in this order when no terminal is chosen and xdg-terminal-exec,
// the freedesktop way of asking for the default one, is not installed.
const FALLBACK_TERMINALS = [
    'org.gnome.Ptyxis.desktop',
    'org.gnome.Console.desktop',
    'org.gnome.Terminal.desktop',
];

const findApp = id => Shell.AppSystem.get_default().lookup_app(id)?.get_app_info() ?? null;

// Opens a new window even when the application is already running.
function open(info, what) {
    if (!info) {
        Main.notifyError('Scooch', `No ${what} found`);
        return;
    }
    const app = Shell.AppSystem.get_default().lookup_app(info.get_id());
    if (app?.can_open_new_window())
        app.open_new_window(-1);
    else
        info.launch([], global.create_app_launch_context(0, -1));
}

export function openTerminal(settings) {
    const chosen = settings.get_string('terminal-app');
    let info = chosen ? findApp(chosen) : null;

    if (!info && GLib.find_program_in_path('xdg-terminal-exec')) {
        Gio.Subprocess.new(['xdg-terminal-exec'], Gio.SubprocessFlags.NONE);
        return;
    }
    info ??= FALLBACK_TERMINALS.map(findApp).find(Boolean) ?? null;
    open(info, 'terminal');
}

export function openBrowser() {
    open(Gio.AppInfo.get_default_for_type('x-scheme-handler/https', false), 'web browser');
}

export function openFileManager() {
    open(Gio.AppInfo.get_default_for_type('inode/directory', false), 'file manager');
}
