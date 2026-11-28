// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Scooch: automatic tiling for GNOME Shell, modelled on COSMIC desktop.
//
// The extension also runs in the "unlock-dialog" session mode (see
// metadata.json). Otherwise locking the screen would disable it, which
// restores every window and loses the layout. The keybindings are only active
// in the normal and overview modes, so nothing reacts to the lock screen.

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {openBrowser, openFileManager, openTerminal} from './lib/launchers.js';
import {TilingManager} from './lib/manager.js';
import {PanelIndicator} from './lib/panelIndicator.js';
import {TilingIndicator} from './lib/quickSettings.js';
import {overrideSystemShortcuts, restoreSystemShortcuts} from './lib/shortcuts.js';
import {ShortcutsPopup} from './lib/shortcutsPopup.js';

const DIRECTIONS = ['left', 'right', 'up', 'down'];
// These repeat while the keys are held.
const RESIZE_NAMES = DIRECTIONS.map(direction => `resize-${direction}`);
export default class ScoochExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        this._popup = new ShortcutsPopup(this._settings);
        this._actions = {
            'show-shortcuts': () => this._popup.open(),
            'close-window': () => this._manager.closeFocused(),
            'toggle-tiling': () => this._manager.toggleTiling(),
            'toggle-floating': () => this._manager.toggleFloating(),
            'toggle-orientation': () => this._manager.toggleOrientation(),
            'toggle-stack': () => this._manager.toggleStack(),
            'resize-mode': () => this._manager.startResize(),
            'swap-windows': () => this._manager.startSwap(),
        };
        for (const direction of DIRECTIONS) {
            this._actions[`focus-${direction}`] = () => this._manager.focus(direction);
            this._actions[`move-${direction}`] = () => this._manager.move(direction);
            this._actions[`resize-${direction}`] = () => this._manager.resizeTowards(direction);
        }

        // Application shortcuts, also available in the overview.
        this._launchers = {
            'launch-terminal': () => openTerminal(this._settings),
            'launch-browser': () => openBrowser(),
            'launch-files': () => openFileManager(),
        };

        this._manager = new TilingManager(this._settings, () => this._updateIndicators());
        this._manager.enable();

        this._quickToggle = new TilingIndicator(() => this._manager.toggleWorkspaceTiling());
        this._panelIndicator = new PanelIndicator(this._settings, {
            isWorkspaceTiled: () => this._manager.isActiveWorkspaceTiled(),
            toggleWorkspace: () => this._manager.toggleWorkspaceTiling(),
            independentMonitors: () => this._manager.independentMonitors(),
            isMonitorTiled: monitor => this._manager.isMonitorTiled(monitor),
            toggleMonitor: monitor => this._manager.toggleMonitorTiling(monitor),
            openPreferences: () => this.openPreferences(),
        });
        Main.panel.addToStatusArea(this.uuid, this._panelIndicator);
        Main.sessionMode.connectObject('updated', () => {
            // Nothing of ours stays over the lock screen.
            if (Main.sessionMode.isLocked)
                this._popup.close();
            this._updateIndicators();
        }, this);
        Main.layoutManager.connectObject(
            'monitors-changed', () => this._updateIndicators(), this);
        this._updateIndicators();

        this._keybindingsAdded = false;
        this._updateKeybindings();
        this._settings.connectObject(
            'changed::override-system-shortcuts', () => this._updateShortcutOverrides(),
            'changed::tiling-enabled', () => {
                this._popup.close();
                this._updateKeybindings();
            },
            this);
    }

    disable() {
        this._popup.close();
        this._popup = null;
        this._settings.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._removeKeybindings();
        this._launchers = null;
        restoreSystemShortcuts(this._settings);

        this._panelIndicator.destroy();
        this._panelIndicator = null;
        this._quickToggle.destroy();
        this._quickToggle = null;
        this._manager.disable();
        this._manager = null;
        this._actions = null;
        this._settings = null;
    }

    // While Scooch is turned off all of its shortcuts are released, so that
    // the system ones work as usual.
    _updateKeybindings() {
        this._removeKeybindings();
        this._updateShortcutOverrides();
        if (!this._settings.get_boolean('tiling-enabled'))
            return;

        for (const [name, action] of Object.entries(this._actions)) {
            const flags = RESIZE_NAMES.includes(name)
                ? Meta.KeyBindingFlags.NONE : Meta.KeyBindingFlags.IGNORE_AUTOREPEAT;
            this._addKeybinding(name, action, Shell.ActionMode.NORMAL, flags);
        }
        for (const [name, action] of Object.entries(this._launchers))
            this._addKeybinding(name, action, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);
        this._keybindingsAdded = true;
    }

    _addKeybinding(name, action, modes, flags = Meta.KeyBindingFlags.IGNORE_AUTOREPEAT) {
        Main.wm.addKeybinding(name, this._settings, flags, modes, action);
    }

    _removeKeybindings() {
        if (!this._keybindingsAdded)
            return;
        [...Object.keys(this._actions), ...Object.keys(this._launchers)]
            .forEach(name => Main.wm.removeKeybinding(name));
        this._keybindingsAdded = false;
    }

    _updateShortcutOverrides() {
        if (this._settings.get_boolean('tiling-enabled') &&
            this._settings.get_boolean('override-system-shortcuts'))
            overrideSystemShortcuts(this._settings,
                [...Object.keys(this._actions), ...Object.keys(this._launchers)]);
        else
            restoreSystemShortcuts(this._settings);
    }

    _updateIndicators() {
        this._quickToggle?.setTiled(this._manager.isActiveWorkspaceTiled());
        this._quickToggle?.setVisible(!Main.sessionMode.isLocked);
        this._panelIndicator?.sync();
    }
}
