// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Colors as the current shell theme paints them.
//
// -st-accent-color only knows the colors of GNOME Settings, while themes may
// hardcode their own. The colors are read from widgets the theme styles: a
// suggested button for the accent, a dialog for background and text.

import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const toCss = (color, alpha) => `rgba(${color.red}, ${color.green}, ${color.blue}, ${alpha})`;

// Background and text color of a widget with the given classes.
function probe(widget) {
    Main.uiGroup.add_child(widget);
    const node = widget.get_theme_node();
    const colors = [node.get_background_color(), node.get_foreground_color()];
    widget.destroy();
    return colors;
}

const suggestedButton = () => probe(new St.Button({style_class: 'button default', visible: false}));

// Returns a CSS color. `alpha` goes from 0 to 1.
export function accentColor(alpha = 1) {
    const [background] = suggestedButton();
    // A theme without a color there: leave it to St.
    return background.alpha ? toCss(background, alpha) : '-st-accent-color';
}

// The text color the theme uses on the accent.
export function accentTextColor() {
    const [, foreground] = suggestedButton();
    return toCss(foreground, 1);
}

// {background(alpha), foreground} of the dialogs of the theme.
export function dialogColors() {
    const [background, foreground] =
        probe(new St.Widget({style_class: 'modal-dialog', visible: false}));
    // Dark, like the stock shell, for a theme without a color there.
    const base = background.alpha ? background : {red: 34, green: 34, blue: 38};
    return {
        background: (alpha = 1) => toCss(base, alpha),
        foreground: toCss(foreground, 1),
    };
}
