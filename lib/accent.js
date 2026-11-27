// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// The accent color as the current shell theme paints it.
//
// -st-accent-color only knows the colors of GNOME Settings, while themes may
// hardcode their own. The background of a suggested button is the accent in
// both cases.

import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Returns a CSS color. `alpha` goes from 0 to 1.
export function accentColor(alpha = 1) {
    const probe = new St.Button({style_class: 'button default', visible: false});
    Main.uiGroup.add_child(probe);
    const color = probe.get_theme_node().get_background_color();
    probe.destroy();

    // A theme without a color there: leave it to St.
    if (!color.alpha)
        return '-st-accent-color';
    return `rgba(${color.red}, ${color.green}, ${color.blue}, ${alpha})`;
}
