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

        this._indicator = new TilingIndicator(() => this._manager.toggleWorkspaceTiling());
        this._manager = new TilingManager(this._settings, () => this._updateIndicator());
        this._manager.enable();
        this._updateIndicator();

        this._updateShortcutOverrides();
        this._settings.connectObject('changed::override-system-shortcuts',
            () => this._updateShortcutOverrides(), this);

        for (const [name, action] of Object.entries(this._actions)) {
            Main.wm.addKeybinding(name, this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL, action);
        }
    }

    disable() {
        for (const name of Object.keys(this._actions))
            Main.wm.removeKeybinding(name);

        this._settings.disconnectObject(this);
        restoreSystemShortcuts(this._settings);

        this._manager.disable();
        this._manager = null;
        this._indicator.destroy();
        this._indicator = null;
        this._actions = null;
        this._settings = null;
    }

    _updateShortcutOverrides() {
        if (this._settings.get_boolean('override-system-shortcuts'))
            overrideSystemShortcuts(this._settings, Object.keys(this._actions));
        else
            restoreSystemShortcuts(this._settings);
    }

    _updateIndicator() {
        this._indicator?.setTiled(this._manager.isActiveWorkspaceTiled());
    }
}
