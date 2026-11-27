// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Quick Settings toggle to enable or disable tiling on the active workspace.

import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const TilingToggle = GObject.registerClass(
class TilingToggle extends QuickToggle {
    _init(onClicked) {
        super._init({
            title: 'Autotiling',
            subtitle: 'This workspace',
            iconName: 'view-grid-symbolic',
        });
        this.connect('clicked', onClicked);
    }
});

export const TilingIndicator = GObject.registerClass(
class TilingIndicator extends SystemIndicator {
    _init(onClicked) {
        super._init();
        this._toggle = new TilingToggle(onClicked);
        this.quickSettingsItems.push(this._toggle);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this);
    }

    setTiled(tiled) {
        this._toggle.checked = tiled;
    }

    setVisible(visible) {
        this._toggle.visible = visible;
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        super.destroy();
    }
});
