// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Active window hint and stack tab bars.
//
// Both live in the window group next to the window they belong to, so that
// windows on top of that one also cover them.

import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {accentColor, dialogColors} from './accent.js';

// Height of the tab bar in logical pixels, before scaling.
export const TAB_BAR_HEIGHT = 34;
// Height of the backdrop hidden behind the rounded corners of the window.
const BACKDROP_HEIGHT = 15;

class TabBar {
    constructor(onDrag) {
        this._onDrag = onDrag;
        this.actor = new St.BoxLayout({style_class: 'scooch-tab-bar', reactive: true});
        this.actor.layout_manager.homogeneous = true;
        this._windows = [];
        this._tabs = [];
        // Sits behind the window and continues the bar below its edge. The bar
        // itself must stay in front, or the resize borders of the window would
        // take the clicks on the tabs.
        this.backdrop = new St.Widget({style_class: 'scooch-tab-backdrop'});
        global.window_group.add_child(this.backdrop);
        global.window_group.add_child(this.actor);
    }

    update(windows, active) {
        if (windows.length !== this._windows.length ||
            windows.some((w, i) => w !== this._windows[i]))
            this._rebuild(windows);

        this._tabs.forEach((tab, i) => {
            if (this._windows[i] === active)
                tab.add_style_pseudo_class('checked');
            else
                tab.remove_style_pseudo_class('checked');
        });
    }

    destroy() {
        this.actor.destroy();
        this.backdrop.destroy();
    }

    _rebuild(windows) {
        this.actor.destroy_all_children();
        this._windows = [...windows];
        this._tabs = windows.map(window => this._createTab(window));
        this._tabs.forEach(tab => this.actor.add_child(tab));
    }

    _createTab(window) {
        const tab = new St.BoxLayout({style_class: 'scooch-tab', x_expand: true, reactive: true});

        const content = new St.BoxLayout({style_class: 'scooch-tab-content', x_expand: true});
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        if (app)
            content.add_child(app.create_icon_texture(16));

        const label = new St.Label({
            text: window.get_title() ?? '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        window.connectObject('notify::title',
            () => (label.text = window.get_title() ?? ''), label);
        content.add_child(label);

        const select = new St.Button({
            style_class: 'scooch-tab-button',
            child: content,
            x_expand: true,
            can_focus: false,
        });
        select.connect('clicked', () => window.activate(global.get_current_time()));

        // Dragging a tab takes its window out of the stack. Once the pointer
        // is over a window, its events no longer reach the shell, so the drag
        // starts when the pointer leaves the tab with the button held.
        let pressed = false;
        select.connect('button-press-event', (_actor, event) => {
            pressed = event.get_button() === Clutter.BUTTON_PRIMARY;
            return Clutter.EVENT_PROPAGATE;
        });
        select.connect('leave-event', (_actor, event) => {
            const [x, y, state] = global.get_pointer();
            // The release may have gone elsewhere, check the button too.
            const dragging = pressed && state & Clutter.ModifierType.BUTTON1_MASK;
            pressed = false;
            if (dragging) {
                const sprite = global.stage.get_context().get_backend()
                    .get_sprite(global.stage, event);
                this._onDrag(window, sprite, event.get_time(), new Graphene.Point({x, y}));
            }
            return Clutter.EVENT_PROPAGATE;
        });

        const close = new St.Button({
            style_class: 'scooch-tab-close',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
            can_focus: false,
        });
        close.connect('clicked', () => window.delete(global.get_current_time()));

        tab.add_child(select);
        tab.add_child(close);
        return tab;
    }
}

export class Decorations {
    // `onTabDrag(window, sprite, time, point)` is called when a tab is dragged.
    constructor(settings, onTabDrag) {
        this._settings = settings;
        this._onTabDrag = onTabDrag;
        this._hint = null;
        this._tabBars = new Map();
    }

    // `stacks`: [{id, windows, active, rect, radii}], only the visible ones.
    // `hint`: {window, rect, radii} or null. `radii` are the corner radii of
    // the window, clockwise from the top left.
    update({stacks, hint}) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const unused = new Set(this._tabBars.keys());

        for (const {id, windows, active, rect, radii} of stacks) {
            let bar = this._tabBars.get(id);
            if (!bar)
                this._tabBars.set(id, bar = new TabBar(this._onTabDrag));
            unused.delete(id);

            bar.update(windows, active);
            // Same corners as the window, so that the border follows both,
            // and the colors of the theme.
            const colors = dialogColors();
            bar.actor.style = `border-radius: ${radii[0]}px ${radii[1]}px 0 0; ` +
                `background-color: ${colors.background()}; color: ${colors.foreground};`;
            bar.backdrop.style = `background-color: ${colors.background()};`;
            bar.actor.set_position(rect.x, rect.y);
            bar.actor.set_size(rect.width, TAB_BAR_HEIGHT * scale);
            this._placeAbove(bar.actor, active);
            bar.backdrop.set_position(rect.x, rect.y + TAB_BAR_HEIGHT * scale);
            bar.backdrop.set_size(rect.width, BACKDROP_HEIGHT * scale);
            this._placeBelow(bar.backdrop, active);
        }
        for (const id of unused) {
            this._tabBars.get(id).destroy();
            this._tabBars.delete(id);
        }

        this._updateHint(hint, scale);
    }

    destroy() {
        this._tabBars.forEach(bar => bar.destroy());
        this._tabBars.clear();
        this._hint?.destroy();
        this._hint = null;
    }

    _updateHint(hint, scale) {
        if (!hint) {
            this._hint?.hide();
            return;
        }
        if (!this._hint) {
            this._hint = new St.Widget({style_class: 'scooch-active-hint', reactive: false});
            global.window_group.add_child(this._hint);
        }

        const width = this._settings.get_int('active-hint-width');
        const outset = width * scale;
        const {x, y, width: w, height: h} = hint.rect;
        // The radius is the outer one: add the width so that the inner edge
        // of the border follows the corners of the window.
        const radius = hint.radii.map(r => `${r ? r + width : 0}px`).join(' ');
        this._hint.style = `border-width: ${width}px; ` +
            `border-radius: ${radius}; ` +
            `border-color: ${accentColor()};`;
        this._hint.set_position(x - outset, y - outset);
        this._hint.set_size(w + 2 * outset, h + 2 * outset);
        this._placeAbove(this._hint, hint.window);
        this._hint.show();
    }

    _placeBelow(actor, window) {
        const sibling = window.get_compositor_private();
        if (sibling?.get_parent() === global.window_group)
            global.window_group.set_child_below_sibling(actor, sibling);
    }

    _placeAbove(actor, window) {
        const sibling = window.get_compositor_private();
        if (sibling?.get_parent() === global.window_group)
            global.window_group.set_child_above_sibling(actor, sibling);
    }
}
