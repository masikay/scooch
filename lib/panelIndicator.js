// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Top bar menu to turn Scooch on and off and to change the common settings.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

// A switch that does not close the menu when used.
const SwitchItem = GObject.registerClass(
class ScoochSwitchItem extends PopupMenu.PopupSwitchMenuItem {
    activate() {
        if (this._switch.mapped)
            this.toggle();
    }
});

const SliderItem = GObject.registerClass(
class ScoochSliderItem extends PopupMenu.PopupBaseMenuItem {
    _init(title, settings, key) {
        super._init({activate: false});

        const range = settings.settings_schema.get_key(key).get_range();
        const [min, max] = range.deepUnpack()[1].deepUnpack();

        this.add_child(new St.Label({
            text: title,
            style_class: 'scooch-slider-title',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this.slider = new Slider(0);
        this.slider.x_expand = true;
        this.slider.add_style_class_name('scooch-slider');
        this.slider.accessible_name = title;
        this.add_child(this.slider);
        const value = new St.Label({
            style_class: 'scooch-slider-value',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(value);

        const show = () => (value.text = `${settings.get_int(key)}`);
        const sync = () => {
            const current = settings.get_int(key);
            // Do not move the handle under the pointer while it is dragged.
            if (Math.round(min + this.slider.value * (max - min)) !== current)
                this.slider.value = (current - min) / (max - min);
            show();
        };
        this.slider.connect('notify::value', () => {
            const chosen = Math.round(min + this.slider.value * (max - min));
            if (chosen !== settings.get_int(key))
                settings.set_int(key, chosen);
        });
        settings.connectObject(`changed::${key}`, sync, this);
        sync();
    }
});

export const PanelIndicator = GObject.registerClass(
class ScoochPanelIndicator extends PanelMenu.Button {
    // `actions`: {isWorkspaceTiled, toggleWorkspace, independentMonitors,
    // isMonitorTiled, toggleMonitor, openPreferences}
    _init(settings, actions) {
        super._init(0.5, 'Scooch');
        this._settings = settings;
        this._actions = actions;

        this._icon = new St.Icon({icon_name: 'view-grid-symbolic', style_class: 'system-status-icon'});
        this.add_child(this._icon);

        this._enabledItem = this._addSwitch('Scooch', 'tiling-enabled');
        this._workspaceItem = new SwitchItem('Tile this workspace', false);
        // 'toggled' is also emitted when sync() sets the switch, act only on
        // a real difference or the two would keep toggling each other.
        this._workspaceItem.connect('toggled', (_item, state) => {
            if (state !== actions.isWorkspaceTiled())
                actions.toggleWorkspace();
        });
        this.menu.addMenuItem(this._workspaceItem);

        // One switch for each monitor that does not follow the workspaces.
        this._monitorSection = new PopupMenu.PopupMenuSection();
        this._monitorItems = new Map();
        this.menu.addMenuItem(this._monitorSection);

        this._addSeparator();
        this._addSlider('Gap between windows', 'inner-gap');
        this._addSlider('Screen edge gap', 'outer-gap');
        this._addSlider('Border width', 'active-hint-width');
        this._addSwitch('Detect corner radius', 'auto-corner-radius');
        const radiusItem = this._addSlider('Corner radius', 'window-corner-radius');
        // The fixed radius only matters without detection.
        const syncRadius = () =>
            radiusItem.setSensitive(!settings.get_boolean('auto-corner-radius'));
        settings.connectObject('changed::auto-corner-radius', syncRadius, radiusItem);
        syncRadius();

        this._addSeparator();
        this._addSwitch('Active window border', 'active-hint');
        this._addSwitch('Animations', 'animations');
        this._addSwitch('Floating windows on top', 'float-above');
        this._addSwitch('Tile new workspaces', 'tile-by-default');

        this._addSeparator();
        this.menu.addAction('All settings…', () => actions.openPreferences());

        // Only visible when the setting says so, and never on the lock screen.
        settings.connectObject(
            'changed::show-panel-indicator', () => this._updateVisibility(), this);
        Main.sessionMode.connectObject('updated', () => this._updateVisibility(), this);
        this._updateVisibility();
        this.sync();
    }

    // Reflects the current state in the menu.
    sync() {
        const enabled = this._settings.get_boolean('tiling-enabled');
        this._workspaceItem.setToggleState(this._actions.isWorkspaceTiled());
        this._workspaceItem.setSensitive(enabled);
        this._icon.opacity = enabled ? 255 : 100;
        this._syncMonitors(enabled);
    }

    _syncMonitors(enabled) {
        const monitors = this._actions.independentMonitors();
        if (monitors.join() !== [...this._monitorItems.keys()].join()) {
            this._monitorSection.removeAll();
            this._monitorItems.clear();
            for (const monitor of monitors) {
                const title = monitors.length === 1
                    ? 'Tile secondary monitor' : `Tile monitor ${monitor + 1}`;
                const item = new SwitchItem(title, this._actions.isMonitorTiled(monitor));
                item.connect('toggled', (_item, state) => {
                    if (state !== this._actions.isMonitorTiled(monitor))
                        this._actions.toggleMonitor(monitor);
                });
                this._monitorSection.addMenuItem(item);
                this._monitorItems.set(monitor, item);
            }
        }
        for (const [monitor, item] of this._monitorItems) {
            item.setToggleState(this._actions.isMonitorTiled(monitor));
            item.setSensitive(enabled);
        }
    }

    _updateVisibility() {
        this.visible = this._settings.get_boolean('show-panel-indicator') &&
            !Main.sessionMode.isLocked;
    }

    _addSwitch(title, key) {
        const item = new SwitchItem(title, this._settings.get_boolean(key));
        item.connect('toggled', (_item, state) => this._settings.set_boolean(key, state));
        this._settings.connectObject(`changed::${key}`,
            (settings) => item.setToggleState(settings.get_boolean(key)), item);
        this.menu.addMenuItem(item);
        return item;
    }

    _addSlider(title, key) {
        const item = new SliderItem(title, this._settings, key);
        this.menu.addMenuItem(item);
        return item;
    }

    _addSeparator() {
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }
});
