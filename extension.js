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

import {TilingManager} from './lib/manager.js';
import {PanelIndicator} from './lib/panelIndicator.js';
import {TilingIndicator} from './lib/quickSettings.js';
import {overrideSystemShortcuts, restoreSystemShortcuts} from './lib/shortcuts.js';

const DIRECTIONS = ['left', 'right', 'up', 'down'];

export default class ScoochExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        this._actions = {
            'toggle-tiling': () => this._manager.toggleWorkspaceTiling(),
            'toggle-floating': () => this._manager.toggleFloating(),
            'toggle-orientation': () => this._manager.toggleOrientation(),
            'toggle-stack': () => this._manager.toggleStack(),
            'resize-grow': () => this._manager.startResize(true),
            'resize-shrink': () => this._manager.startResize(false),
        };
        for (const direction of DIRECTIONS) {
            this._actions[`focus-${direction}`] = () => this._manager.focus(direction);
            this._actions[`move-${direction}`] = () => this._manager.move(direction);
        }

        this._manager = new TilingManager(this._settings, () => this._updateIndicators());
        this._manager.enable();

        this._quickToggle = new TilingIndicator(() => this._manager.toggleWorkspaceTiling());
        this._panelIndicator = new PanelIndicator(this._settings, {
            isWorkspaceTiled: () => this._manager.isActiveWorkspaceTiled(),
            toggleWorkspace: () => this._manager.toggleWorkspaceTiling(),
            openPreferences: () => this.openPreferences(),
        });
        Main.panel.addToStatusArea(this.uuid, this._panelIndicator);
        Main.sessionMode.connectObject('updated', () => this._updateIndicators(), this);
        this._updateIndicators();

        this._keybindingsAdded = false;
        this._updateKeybindings();
        this._settings.connectObject(
            'changed::override-system-shortcuts', () => this._updateShortcutOverrides(),
            'changed::tiling-enabled', () => this._updateKeybindings(),
            this);
    }

    disable() {
        this._settings.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._removeKeybindings();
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

    // While Scooch is turned off its shortcuts are released, so that the
    // system ones work as usual.
    _updateKeybindings() {
        this._removeKeybindings();
        this._updateShortcutOverrides();
        if (!this._settings.get_boolean('tiling-enabled'))
            return;

        for (const [name, action] of Object.entries(this._actions)) {
            Main.wm.addKeybinding(name, this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL, action);
        }
        this._keybindingsAdded = true;
    }

    _removeKeybindings() {
        if (!this._keybindingsAdded)
            return;
        Object.keys(this._actions).forEach(name => Main.wm.removeKeybinding(name));
        this._keybindingsAdded = false;
    }

    _updateShortcutOverrides() {
        if (this._settings.get_boolean('tiling-enabled') &&
            this._settings.get_boolean('override-system-shortcuts'))
            overrideSystemShortcuts(this._settings, Object.keys(this._actions));
        else
            restoreSystemShortcuts(this._settings);
    }

    _updateIndicators() {
        this._quickToggle?.setTiled(this._manager.isActiveWorkspaceTiled());
        this._quickToggle?.setVisible(!Main.sessionMode.isLocked);
        this._panelIndicator?.sync();
    }
}
