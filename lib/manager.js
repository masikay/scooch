// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Glue between Mutter and the layout trees.
//
// Instead of patching the trees from every signal, signals only schedule a
// "sync". The sync looks at all windows, decides which tree (if any) each one
// belongs to, updates the trees and applies the resulting geometry.

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {accentColor, accentTextColor, dialogColors} from './accent.js';
import {Animator} from './animator.js';
import {CornerDetector} from './cornerDetector.js';
import {Decorations, TAB_BAR_HEIGHT} from './decorations.js';
import {ResizeMode} from './resizeMode.js';
import {SwapMode} from './swapMode.js';
import {Tree, closestInDirection, swapTiles} from './tree.js';

// How many times a window that ignores the requested geometry is asked again.
const MAX_APPLY_RETRIES = 3;
// Central portion of a window where dropping another window swaps the two.
const SWAP_ZONE = 0.4;
// Height of the band at the top of a window where dropping another one stacks
// the two, in logical pixels.
const STACK_ZONE_HEIGHT = 60;
// New windows are placed without animation during this time.
const OPENING_TIME_US = 500000;
// Longest wait for a window to arrive on another monitor.
const MOVE_TIMEOUT_US = 1000000;

const RESIZE_BITS = 0xf000;
const UNCONSTRAINED_BIT = 0x400;

const copyRect = r => ({x: r.x, y: r.y, width: r.width, height: r.height});
const sameRect = (a, b) =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

function isResizeOp(op) {
    return (op & RESIZE_BITS) !== 0 ||
        (op & ~UNCONSTRAINED_BIT) === Meta.GrabOp.KEYBOARD_RESIZING_UNKNOWN;
}

export class TilingManager {
    constructor(settings, onStateChanged) {
        this._settings = settings;
        this._onStateChanged = onStateChanged;
    }

    enable() {
        // Meta.Window -> per window state
        this._windows = new Map();
        // Meta.Workspace (or null) -> Map(monitor index -> Tree)
        this._trees = new Map();
        // Most recently focused window first
        this._focusHistory = [];
        this._grab = null;
        this._syncId = 0;
        this._preview = null;
        this._stackZone = null;
        this._decorationsId = 0;
        this._animator = new Animator(this._settings, () => this._queueDecorations());
        this._decorations = new Decorations(this._settings,
            (...args) => this._dragTab(...args));
        this._corners = new CornerDetector(() => this._onCornersMeasured());
        this._resizeMode = new ResizeMode(
            (window, direction) => this.resizeTowards(direction, window),
            () => this._queueDecorations());
        this._swapMode = new SwapMode({
            neighbour: (window, direction) => this._neighbourTile(window, direction),
            tileRect: window => this._treeOf(window)?.rectOf(window) ?? null,
            radii: window => this._radii(window),
            swap: (a, b) => this._swapWindows(a, b),
        }, () => this._queueDecorations());

        const display = global.display;
        display.connectObject(
            'window-created', (_d, window) => this._track(window),
            'notify::focus-window', () => this._onFocusChanged(),
            'grab-op-begin', (_d, window, op) => this._onGrabBegin(window, op),
            'grab-op-end', (_d, window) => this._onGrabEnd(window),
            'workareas-changed', () => this.queueSync(),
            'window-entered-monitor', () => this.queueSync(),
            'in-fullscreen-changed', () => this.queueSync(),
            'restacked', () => this._queueDecorations(),
            this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => {
                this._queueDecorations();
                this._onStateChanged();
            },
            'workspace-removed', (_manager, index) => {
                this._shiftWorkspaceChoices(index);
                this.queueSync();
            },
            this);
        this._settings.connectObject(
            'changed::tile-by-default', () => this._onDefaultChanged(),
            'changed::workspace-tiling', () => this._onDefaultChanged(),
            'changed::monitor-tiling', () => this._onDefaultChanged(),
            'changed::tiling-enabled', () => this._onEnabledChanged(),
            'changed::window-corner-radius', () => this._queueDecorations(),
            'changed::auto-corner-radius', () => this._queueDecorations(),
            'changed::inner-gap', () => this.queueSync(),
            'changed::outer-gap', () => this.queueSync(),
            'changed::float-above', () => this._updateAllAbove(),
            'changed::floating-wm-classes', () => this.queueSync(),
            'changed::active-hint', () => this._queueDecorations(),
            'changed::active-hint-width', () => this._queueDecorations(),
            this);

        // The accent color comes from the theme, which can change at any time.
        St.ThemeContext.get_for_stage(global.stage).connectObject(
            'changed', () => this._queueDecorations(), this);

        const existing = global.get_window_actors()
            .map(actor => actor.meta_window)
            .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        for (const window of existing)
            this._track(window, true);
        this._onFocusChanged();
        this.queueSync();
    }

    disable() {
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._settings.disconnectObject(this);
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this._grab = null;
        this._hidePreview();
        this._resizeMode.stop();
        this._resizeMode = null;
        this._swapMode.stop();
        this._swapMode = null;
        this._animator.destroy();
        this._animator = null;
        if (this._decorationsId)
            global.compositor.get_laters().remove(this._decorationsId);
        this._decorationsId = 0;
        this._decorations.destroy();
        this._decorations = null;
        this._corners.destroy();
        this._corners = null;

        // Give every window back its original geometry.
        for (const [window, state] of this._windows) {
            this._disconnectWindow(window, state);
            this._setAbove(window, state, false);
            this._restore(window, state);
            this._cancelPendingRestore(state);
        }

        this._windows = null;
        this._trees = null;
        this._focusHistory = null;
    }

    // ---- Public actions --------------------------------------------------

    isActiveWorkspaceTiled() {
        return this._isTiled(global.workspace_manager.get_active_workspace());
    }

    // Monitors that do not switch workspaces ("workspaces on the primary
    // display only") are turned on and off on their own.
    independentMonitors() {
        return Array.from({length: global.display.get_n_monitors()}, (_, i) => i)
            .filter(monitor => this._isIndependent(monitor));
    }

    isMonitorTiled(monitor) {
        return this._settings.get_boolean('tiling-enabled') &&
            (this._choices('monitor-tiling')[this._connector(monitor)] ?? true);
    }

    toggleMonitorTiling(monitor) {
        const tiled = !this.isMonitorTiled(monitor);
        this._remember('monitor-tiling', this._connector(monitor), tiled);
        // Asking for tiling turns Scooch back on.
        if (tiled)
            this._settings.set_boolean('tiling-enabled', true);
        this._updateAllAbove();
        this.queueSync();
        this._onStateChanged();
    }

    // Acts on whatever is in front of the user: the monitor of the focused
    // window, or the one with the pointer when nothing is focused.
    toggleTiling() {
        const monitor = global.display.focus_window?.get_monitor() ??
            global.display.get_current_monitor();
        if (this._isIndependent(monitor))
            this.toggleMonitorTiling(monitor);
        else
            this.toggleWorkspaceTiling();
    }

    toggleWorkspaceTiling() {
        const workspace = global.workspace_manager.get_active_workspace();
        const tiled = !this._isTiled(workspace);
        this._remember('workspace-tiling', workspace.index(), tiled);
        // Asking for tiling turns Scooch back on.
        if (tiled)
            this._settings.set_boolean('tiling-enabled', true);
        this._updateAllAbove();
        this.queueSync();
        this._onStateChanged();
    }

    toggleFloating() {
        const window = global.display.focus_window;
        const state = this._windows.get(window);
        if (!state || !this._canTile(window))
            return;

        state.floating = !this._isFloating(window, state);
        this._sync();
        window.raise();
    }

    closeFocused() {
        const window = global.display.focus_window;
        if (window?.can_close())
            window.delete(global.get_current_time());
    }

    toggleOrientation() {
        const window = global.display.focus_window;
        const tree = this._treeOf(window);
        if (!tree)
            return;
        tree.toggleOrientation(window);
        this.queueSync();
    }

    toggleStack() {
        const window = global.display.focus_window;
        const tree = this._treeOf(window);
        if (!tree)
            return;
        tree.toggleStack(window);
        this._sync();
    }

    startResize() {
        const window = global.display.focus_window;
        if (!window || !this._windows.has(window) || window.is_maximized() ||
            window.is_fullscreen() || !window.allows_resize())
            return;
        this._resizeMode.start(window);
    }

    // Moves a divider of the focused window towards `direction` ('left',
    // 'right', 'up', 'down'): a window on the left grows with the right arrow,
    // one on the right grows with the left arrow, and likewise vertically.
    // The window is passed by resize mode, which holds the keyboard focus.
    resizeTowards(direction, window = global.display.focus_window) {
        if (!window || !this._windows.has(window) || window.is_maximized() ||
            window.is_fullscreen() || !window.allows_resize())
            return;

        const horizontal = direction === 'left' || direction === 'right';
        const [far, near] = horizontal ? ['right', 'left'] : ['bottom', 'top'];
        const edge = this._movableEdge(window, horizontal, far, near);
        // Moving the far edge forwards, or the near one backwards, grows.
        const forwards = direction === 'right' || direction === 'down';
        const sign = forwards === (edge === far) ? 1 : -1;
        this._resizeBy(window, edge, sign * this._settings.get_int('resize-step'));
    }

    // The edge of a window that faces the rest of the screen.
    _movableEdge(window, horizontal, far, near) {
        const tree = this._treeOf(window);
        if (tree)
            return tree.hasDivider(window, far) ? far : near;

        // Floating: decided by the half of the screen the window is in.
        const [position, size] = horizontal ? ['x', 'width'] : ['y', 'height'];
        const frame = window.get_frame_rect();
        const state = this._windows.get(window);
        // Resizing moves the center, possibly into the other half. Keep the
        // same side as long as the edge that stays put has not moved.
        const fixed = edge => edge === far ? frame[position] : frame[position] + frame[size];
        const last = state.resizeSides[position];
        if (last && fixed(last.edge) === last.fixed)
            return last.edge;

        const area = window.get_work_area_current_monitor();
        const center = frame[position] + frame[size] / 2;
        const edge = center <= area[position] + area[size] / 2 ? far : near;
        state.resizeSides[position] = {edge, fixed: fixed(edge)};
        return edge;
    }

    // Leaves the resize and swap modes, which hold the keyboard.
    stopModes() {
        this._resizeMode.stop();
        this._swapMode.stop();
    }

    startSwap() {
        const window = global.display.focus_window;
        if (!this._treeOf(window) || window.is_maximized() || window.is_fullscreen())
            return;
        this._swapMode.start(window);
    }

    focus(direction) {
        const window = global.display.focus_window;
        if (!window)
            return;

        // Consider every visible window on the active workspace, so that
        // floating windows and other monitors can be reached too.
        const workspace = global.workspace_manager.get_active_workspace();
        const own = this._treeOf(window);
        const tab = own?.stackOf(window) ? own.neighbourTab(window, direction) : null;
        if (tab) {
            tab.activate(global.get_current_time());
            return;
        }

        // Windows hidden behind the active tab of a stack are skipped.
        const candidates = [...this._windows.keys()]
            .filter(w => w !== window && !w.minimized && !w.is_skip_taskbar() &&
                w.located_on_workspace(workspace) &&
                (this._treeOf(w)?.isActive(w) ?? true) && !own?.sameLeaf(window, w))
            .map(w => [w, w.get_frame_rect()]);
        const target = closestInDirection(window.get_frame_rect(), candidates, direction);
        target?.activate(global.get_current_time());
    }

    move(direction) {
        const window = global.display.focus_window;
        const tree = this._treeOf(window);
        if (!this._windows.has(window) ||
            (tree && (window.is_maximized() || window.is_fullscreen())))
            return;

        if (tree?.move(window, direction)) {
            this.queueSync();
            return;
        }

        // Nothing left on this side, or a window that is not tiled: continue to
        // the neighbouring monitor. We hold GNOME's shortcuts for this.
        const metaDirection = {
            left: Meta.DisplayDirection.LEFT,
            right: Meta.DisplayDirection.RIGHT,
            up: Meta.DisplayDirection.UP,
            down: Meta.DisplayDirection.DOWN,
        }[direction];
        const monitor = global.display.get_monitor_neighbor_index(
            window.get_monitor(), metaDirection);
        if (monitor < 0)
            return;

        const state = this._windows.get(window);
        if (state.tree) {
            // The sync places it there, in a tile or with its saved geometry.
            this._expectOnMonitor(state, monitor);
            this._sync();
        } else {
            window.move_to_monitor(monitor);
            this.queueSync();
        }
    }

    queueSync() {
        if (this._syncId || !this._windows)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- Window tracking -------------------------------------------------

    _track(window, existing = false) {
        if (this._windows.has(window) || window.is_override_redirect())
            return;

        const state = {
            ready: false,
            floating: null,     // null: no explicit user choice
            floatRect: null,    // last geometry seen while not tiled
            saved: null,        // set while the window has a tiled geometry
            target: null,       // geometry requested by the layout
            retries: 0,
            madeAbove: false,
            tree: null,
            shownAt: 0,         // when a new window was first drawn
            movingTo: null,     // {monitor, until} while changing monitor
            resizeSides: {},    // edge being resized per axis, when floating
            stackMate: null,    // to rejoin a stack after being minimized
            pendingRestoreId: 0,
            actor: window.get_compositor_private(),
        };
        this._windows.set(window, state);

        window.connectObject(
            'unmanaging', () => this._untrack(window),
            'position-changed', () => this._onGeometryChanged(window, state),
            'size-changed', () => this._onGeometryChanged(window, state),
            'workspace-changed', () => this.queueSync(),
            'notify::minimized', () => {
                this._animator.stop(window);
                this.queueSync();
            },
            'notify::fullscreen', () => this.queueSync(),
            'notify::maximized-horizontally', () => this.queueSync(),
            'notify::maximized-vertically', () => this.queueSync(),
            'notify::on-all-workspaces', () => this.queueSync(),
            'notify::wm-class', () => this.queueSync(),
            this);

        const markReady = () => {
            state.ready = true;
            this._recordFloatRect(window, state);
            this.queueSync();
        };

        // A new window has no meaningful geometry until it has been drawn.
        if (existing) {
            markReady();
        } else {
            state.actor?.connectObject('first-frame', () => {
                state.shownAt = GLib.get_monotonic_time();
                markReady();
            }, this);
        }
    }

    _disconnectWindow(window, state) {
        window.disconnectObject(this);
        // The actor may already be destroyed once the window is unmanaged.
        if (window.get_compositor_private() === state.actor)
            state.actor?.disconnectObject(this);
    }

    _untrack(window) {
        const state = this._windows.get(window);
        if (!state)
            return;
        this._disconnectWindow(window, state);
        this._cancelPendingRestore(state);
        this._animator.stop(window);
        // Closing the focused tab moves the focus to the next one.
        const tree = state.tree;
        const mate = tree?.stackOf(window)?.items.find(w => w !== window);
        const wasFocused = this._focusHistory[0] === window;
        tree?.remove(window);
        this._windows.delete(window);
        this._swapMode?.forget(window);
        this._focusHistory = this._focusHistory.filter(w => w !== window);
        if (this._grab?.window === window) {
            this._grab = null;
            this._hidePreview();
        }
        if (mate && wasFocused)
            tree.stackOf(mate)?.active.activate(global.get_current_time());
        this.queueSync();
    }

    _onFocusChanged() {
        const window = global.display.focus_window;
        this._queueDecorations();
        if (!window)
            return;
        this._focusHistory = [window, ...this._focusHistory.filter(w => w !== window)];
        this._corners.invalidate(window);
        const tree = this._treeOf(window);
        if (tree) {
            tree.activate(window);
            this._raiseStacks(tree);
        }
    }

    _onGeometryChanged(window, state) {
        if (!state.ready)
            return;
        this._queueDecorations();

        if (this._grab?.window === window) {
            this._onGrabGeometry();
            return;
        }

        if (!state.saved) {
            this._recordFloatRect(window, state);
            return;
        }

        // Some clients ignore the first request, ask again a few times.
        if (state.tree && state.target && state.retries < MAX_APPLY_RETRIES &&
            !window.is_maximized() && !window.is_fullscreen() &&
            !sameRect(window.get_frame_rect(), state.target)) {
            state.retries++;
            this.queueSync();
        }
    }

    _recordFloatRect(window, state) {
        if (state.saved || state.pendingRestoreId ||
            window.is_maximized() || window.is_fullscreen() || window.minimized)
            return;
        const rect = window.get_frame_rect();
        if (rect.width > 0 && rect.height > 0)
            state.floatRect = copyRect(rect);
    }

    // ---- Monitor changes -------------------------------------------------

    // A window that must be resized to move to another monitor only gets there
    // once the client has redrawn. Until then it counts as already there, or
    // it would be sent back to the monitor it is leaving.
    _expectOnMonitor(state, monitor) {
        state.movingTo = {monitor, until: GLib.get_monotonic_time() + MOVE_TIMEOUT_US};
    }

    _monitorOf(window, state) {
        const move = state?.movingTo;
        if (move && window.get_monitor() !== move.monitor &&
            GLib.get_monotonic_time() < move.until)
            return move.monitor;
        if (state)
            state.movingTo = null;
        return window.get_monitor();
    }

    // ---- Eligibility -----------------------------------------------------

    _isIndependent(monitor) {
        return Meta.prefs_get_workspaces_only_on_primary() &&
            monitor !== global.display.get_primary_monitor();
    }

    // Whether tiling applies on a monitor while `workspace` is shown there.
    _isTiledOn(workspace, monitor) {
        return this._isIndependent(monitor)
            ? this.isMonitorTiled(monitor)
            : this._isTiled(workspace ?? global.workspace_manager.get_active_workspace());
    }

    _isTiled(workspace) {
        if (!this._settings.get_boolean('tiling-enabled'))
            return false;
        return this._choices('workspace-tiling')[workspace.index()] ??
            this._settings.get_boolean('tile-by-default');
    }

    // ---- Remembered switches ---------------------------------------------

    // Choices are stored in the settings to survive the session. Workspaces
    // are known by their position and monitors by their connector.
    _choices(key) {
        return this._settings.get_value(key).deepUnpack();
    }

    _remember(key, name, value) {
        this._storeChoices(key, {...this._choices(key), [name]: value});
    }

    _storeChoices(key, choices) {
        this._settings.set_value(key, new GLib.Variant('a{sb}', choices));
    }

    _connector(monitor) {
        const logical = global.backend.get_monitor_manager().get_logical_monitors()
            .find(l => l.get_number() === monitor);
        return logical?.get_monitors()[0]?.get_connector() ?? `${monitor}`;
    }

    // When a workspace disappears the following ones move down, and their
    // choices go with them. Removing empty workspaces at the end, which GNOME
    // does all the time, keeps the choices for when they are created again.
    _shiftWorkspaceChoices(removed) {
        const workspaceManager = global.workspace_manager;
        let occupied = false;
        for (let i = removed; i < workspaceManager.get_n_workspaces(); i++) {
            occupied ||= workspaceManager.get_workspace_by_index(i).list_windows()
                .some(window => !window.is_on_all_workspaces());
        }
        if (!occupied)
            return;

        const shifted = {};
        for (const [name, value] of Object.entries(this._choices('workspace-tiling'))) {
            const index = Number(name);
            if (index !== removed)
                shifted[index > removed ? index - 1 : index] = value;
        }
        this._storeChoices('workspace-tiling', shifted);
    }

    _canTile(window) {
        if (window.get_window_type() !== Meta.WindowType.NORMAL ||
            window.is_skip_taskbar() || window.get_transient_for())
            return false;
        // Maximized and fullscreen windows report that they cannot be resized.
        return window.is_maximized() || window.is_fullscreen() || window.allows_resize();
    }

    _isFloating(window, state) {
        if (state.floating !== null)
            return state.floating;
        const wmClass = window.get_wm_class()?.toLowerCase();
        return this._settings.get_strv('floating-wm-classes')
            .some(entry => entry.toLowerCase() === wmClass);
    }

    // Returns {workspace, monitor} when tiling applies to the window. The
    // workspace is null for monitors whose windows are on all workspaces.
    _placement(window, state) {
        if (!state.ready || !this._canTile(window) || this._isFloating(window, state))
            return null;

        const monitor = this._monitorOf(window, state);
        if (monitor < 0)
            return null;

        let workspace = window.get_workspace();
        if (state.movingTo) {
            // "On all workspaces" still describes the monitor being left.
            workspace = this._isIndependent(monitor) ? null : workspace;
        } else if (window.is_on_all_workspaces()) {
            // With "workspaces only on primary" the other monitors behave as
            // a single workspace. Sticky windows elsewhere stay floating.
            if (!Meta.prefs_get_workspaces_only_on_primary() ||
                monitor === global.display.get_primary_monitor())
                return null;
            workspace = null;
        }

        return this._isTiledOn(workspace, monitor) ? {workspace, monitor} : null;
    }

    _treeFor({workspace, monitor}) {
        let monitors = this._trees.get(workspace);
        if (!monitors)
            this._trees.set(workspace, monitors = new Map());
        let tree = monitors.get(monitor);
        if (!tree)
            monitors.set(monitor, tree = new Tree());
        return tree;
    }

    _treeOf(window) {
        return this._windows.get(window)?.tree ?? null;
    }

    // ---- Sync ------------------------------------------------------------

    _sync() {
        // Trees must not change under the user's pointer.
        if (this._grab)
            return;

        // First remove windows that left their tree, then insert new ones.
        const insertions = [];
        for (const [window, state] of this._windows) {
            const placement = this._placement(window, state);
            // A minimized window keeps its saved geometry but frees its tile.
            const tree = placement && !window.minimized ? this._treeFor(placement) : null;

            if (state.tree !== tree) {
                if (state.tree) {
                    state.stackMate =
                        state.tree.stackOf(window)?.items.find(w => w !== window) ?? null;
                    state.tree.remove(window);
                }
                state.tree = null;
                state.target = null;
                if (tree)
                    insertions.push({window, state, tree, placement});
            }
            if (!placement && state.saved) {
                this._setAbove(window, state, false);
                this._restore(window, state);
            }
        }

        insertions.sort((a, b) => a.window.get_stable_sequence() - b.window.get_stable_sequence());
        for (const {window, state, tree, placement} of insertions) {
            // Compute current rectangles, they decide the split direction.
            this._layout(tree, placement.workspace, placement.monitor);
            const target = this._focusHistory.find(w => w !== window && tree.has(w));
            if (tree.stackOf(state.stackMate))
                tree.addToStack(window, state.stackMate);
            else
                tree.insert(window, target);
            state.stackMate = null;
            state.tree = tree;
            this._save(window, state);
        }

        this._pruneTrees();
        this._applyAll();
        this._updateAllAbove();
        for (const monitors of this._trees.values())
            monitors.forEach(tree => this._raiseStacks(tree));
        this._queueDecorations();
    }

    // Keeps the active tab of every stack in front of the others.
    _raiseStacks(tree) {
        for (const {items, active} of tree.stacks()) {
            if (items.length > 1 &&
                global.display.sort_windows_by_stacking(items).at(-1) !== active)
                active.raise();
        }
    }

    _pruneTrees() {
        const workspaceManager = global.workspace_manager;
        const workspaces = new Set([null]);
        for (let i = 0; i < workspaceManager.get_n_workspaces(); i++)
            workspaces.add(workspaceManager.get_workspace_by_index(i));

        for (const [workspace, monitors] of this._trees) {
            for (const [monitor, tree] of monitors) {
                if (!tree.size)
                    monitors.delete(monitor);
            }
            if (!workspaces.has(workspace) || !monitors.size)
                this._trees.delete(workspace);
        }
    }

    _layout(tree, workspace, monitor) {
        const area = (workspace ?? global.workspace_manager.get_active_workspace())
            .get_work_area_for_monitor(monitor);
        const gaps = {
            inner: this._settings.get_int('inner-gap'),
            outer: this._settings.get_int('outer-gap'),
            tab: TAB_BAR_HEIGHT * St.ThemeContext.get_for_stage(global.stage).scale_factor,
        };
        return tree.layout(area, gaps, window => {
            const [ok, width, height] = window.get_min_size();
            return ok ? {width, height} : null;
        });
    }

    _applyAll() {
        for (const [workspace, monitors] of this._trees) {
            for (const [monitor, tree] of monitors) {
                for (const [window, rect] of this._layout(tree, workspace, monitor))
                    this._apply(window, rect);
            }
        }
    }

    _apply(window, rect) {
        const state = this._windows.get(window);
        if (!state || this._grab?.window === window)
            return;

        if (!state.target || !sameRect(state.target, rect)) {
            state.target = rect;
            state.retries = 0;
        }
        // Maximized and fullscreen windows keep their place in the tree and
        // get the tiled geometry back when they leave that state.
        if (window.is_maximized() || window.is_fullscreen())
            return;
        const frame = window.get_frame_rect();
        if (!sameRect(frame, rect)) {
            // GNOME is still running its own animation on new windows.
            const opening = GLib.get_monotonic_time() - state.shownAt < OPENING_TIME_US;
            if (!opening && !this._grab)
                this._animator.prepare(window);
            // A client that cannot take the requested size (larger minimum
            // size) would otherwise keep its old position too.
            if (state.retries > 0 && (frame.x !== rect.x || frame.y !== rect.y))
                window.move_frame(true, rect.x, rect.y);
            window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
        }
    }

    // ---- Original geometry -----------------------------------------------

    _save(window, state) {
        this._cancelPendingRestore(state);
        if (state.saved)
            return;

        this._recordFloatRect(window, state);
        state.saved = {
            rect: state.floatRect,
            maximized: window.get_maximize_flags(),
        };
        if (window.is_maximized())
            window.unmaximize();
        else if (state.saved.maximized)
            window.set_unmaximize_flags(state.saved.maximized);
    }

    _restore(window, state) {
        const saved = state.saved;
        if (!saved)
            return;

        // Geometry cannot be changed while fullscreen, try again later.
        if (window.is_fullscreen()) {
            if (this._windows && !state.pendingRestoreId) {
                state.pendingRestoreId = window.connect('notify::fullscreen', () => {
                    if (window.is_fullscreen())
                        return;
                    this._cancelPendingRestore(state);
                    this._restore(window, state);
                });
            }
            return;
        }

        state.saved = null;
        state.target = null;

        if (window.get_maximize_flags())
            window.unmaximize();
        if (saved.rect) {
            const rect = this._keepOnScreen(window, saved.rect);
            // Not available while the extension is being disabled.
            this._animator?.prepare(window);
            window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
            state.floatRect = rect;
        }
        if (saved.maximized)
            window.set_maximize_flags(saved.maximized);
    }

    _cancelPendingRestore(state) {
        if (!state.pendingRestoreId)
            return;
        for (const [window, other] of this._windows) {
            if (other === state)
                window.disconnect(state.pendingRestoreId);
        }
        state.pendingRestoreId = 0;
    }

    // Adapts a saved geometry to where the window is now. It may have been
    // moved to another monitor, or monitors may have changed meanwhile: the
    // window stays on its current one, at the same place relative to it.
    _keepOnScreen(window, saved) {
        const display = global.display;
        const monitor = this._monitorOf(window, this._windows?.get(window));
        const origin = display.get_monitor_index_for_rect(new Mtk.Rectangle(saved));
        const rect = {...saved};
        if (origin >= 0 && origin !== monitor) {
            const from = display.get_monitor_geometry(origin);
            const to = display.get_monitor_geometry(monitor);
            rect.x += to.x - from.x;
            rect.y += to.y - from.y;
        }
        const area = window.get_work_area_for_monitor(monitor);
        const width = Math.min(rect.width, area.width);
        const height = Math.min(rect.height, area.height);
        return {
            x: Math.min(Math.max(rect.x, area.x), area.x + area.width - width),
            y: Math.min(Math.max(rect.y, area.y), area.y + area.height - height),
            width,
            height,
        };
    }

    // ---- Floating windows stacking ---------------------------------------

    _setAbove(window, state, above) {
        if (above && this._settings.get_boolean('float-above') && !window.is_above()) {
            window.make_above();
            state.madeAbove = true;
        } else if (!above && state.madeAbove) {
            window.unmake_above();
            state.madeAbove = false;
        }
    }

    _updateAllAbove() {
        const enabled = this._settings.get_boolean('float-above');
        for (const [window, state] of this._windows) {
            const workspace = window.get_workspace();
            const wanted = enabled && state.floating === true &&
                workspace !== null && window.get_monitor() >= 0 &&
                this._isTiledOn(workspace, window.get_monitor());
            if (wanted !== state.madeAbove)
                this._setAbove(window, state, wanted);
        }
    }

    _onDefaultChanged() {
        this.queueSync();
        this._onStateChanged();
    }

    _onEnabledChanged() {
        this._resizeMode.stop();
        this._swapMode.stop();
        this._updateAllAbove();
        this._queueDecorations();
        this.queueSync();
        this._onStateChanged();
    }

    // ---- Mouse (and keyboard) move and resize ----------------------------

    _onGrabBegin(window, op) {
        const state = this._windows.get(window);
        if (!state?.tree)
            return;
        this._animator.stop(window);
        this._grab = {
            window,
            resizing: isResizeOp(op),
            lastRect: copyRect(window.get_frame_rect()),
        };
    }

    _onGrabGeometry() {
        const {window, resizing, lastRect} = this._grab;
        const state = this._windows.get(window);

        if (!resizing) {
            this._updatePreview();
            return;
        }

        const rect = copyRect(window.get_frame_rect());
        state.tree.resize(window, {
            left: rect.x - lastRect.x,
            right: rect.x + rect.width - (lastRect.x + lastRect.width),
            top: rect.y - lastRect.y,
            bottom: rect.y + rect.height - (lastRect.y + lastRect.height),
        }, this._settings.get_int('inner-gap'));
        this._grab.lastRect = rect;
        this._applyAll();
    }

    _onGrabEnd(window) {
        if (this._grab?.window !== window)
            return;
        const {resizing} = this._grab;
        const drop = resizing ? null : this._findDrop();
        this._grab = null;
        this._hidePreview();

        const state = this._windows.get(window);
        if (drop && state) {
            // GNOME edge tiling may have maximized the window on drop.
            if (window.get_maximize_flags())
                window.unmaximize();
            this._performDrop(window, state, drop);
        }
        if (state) {
            state.target = null;
            state.retries = 0;
        }
        this.queueSync();
    }

    // Describes what dropping the grabbed window at the pointer would do.
    _findDrop() {
        const {window} = this._grab;
        const [x, y] = global.get_pointer();
        const monitor = global.display.get_monitor_index_for_rect(
            new Mtk.Rectangle({x, y, width: 1, height: 1}));
        if (monitor < 0)
            return null;

        let workspace = global.workspace_manager.get_active_workspace();
        if (Meta.prefs_get_workspaces_only_on_primary() &&
            monitor !== global.display.get_primary_monitor())
            workspace = null;
        if (!this._isTiledOn(workspace, monitor))
            return null;

        const tree = this._trees.get(workspace)?.get(monitor) ?? null;
        const placement = {workspace, monitor};
        const contains = r => r && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
        const target = tree?.itemAt(x, y, window) ?? null;

        if (!target) {
            // Over its own tile, a gap, or an empty monitor.
            if (tree?.has(window))
                return null;
            const area = (workspace ?? global.workspace_manager.get_active_workspace())
                .get_work_area_for_monitor(monitor);
            const radius = this._settings.get_int('window-corner-radius');
            return {placement, target: null, side: null, preview: area,
                radii: [radius, radius, radius, radius]};
        }

        const rect = tree.rectOf(target);
        const stacked = !!tree.stackOf(target);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // The band at the top stacks, the rest of the window swaps in the
        // middle and splits near the edges. The middle of a stack joins it too.
        const band = Math.min(STACK_ZONE_HEIGHT * scale, Math.round(rect.height / 3));
        const onBand = y < rect.y + band;
        const rx = (x - rect.x) / rect.width - 0.5;
        const ry = (y - rect.y - band) / (rect.height - band) - 0.5;
        let side = null;
        if (!onBand && (Math.abs(rx) > SWAP_ZONE / 2 || Math.abs(ry) > SWAP_ZONE / 2)) {
            if (Math.abs(rx) > Math.abs(ry))
                side = rx < 0 ? 'left' : 'right';
            else
                side = ry < 0 ? 'top' : 'bottom';
        }

        const own = tree.sameLeaf(window, target);
        // Over its own stack only the edges do something: they unstack.
        if (own && !side)
            return null;

        const join = !side && (stacked || onBand);
        // A tab dragged to the middle of another window leaves its stack and
        // splits that one: swapping would move the whole stack.
        const sourceTree = this._treeOf(window);
        const leavesStack = (sourceTree?.stackOf(window)?.items.length ?? 0) > 1;
        if (!side && !join && leavesStack) {
            if (rect.width >= rect.height)
                side = rx < 0 ? 'left' : 'right';
            else
                side = ry < 0 ? 'top' : 'bottom';
        }
        const preview = copyRect(rect);
        if (side === 'left' || side === 'right')
            preview.width = Math.round(rect.width / 2);
        if (side === 'top' || side === 'bottom')
            preview.height = Math.round(rect.height / 2);
        if (side === 'right')
            preview.x += rect.width - preview.width;
        if (side === 'bottom')
            preview.y += rect.height - preview.height;

        const zone = own ? null : {...copyRect(rect), height: band};
        const label = join ? 'Stack' : own ? 'Unstack' : side ? 'Split' : 'Swap';
        return {placement, target, side, join, preview, zone, label,
            radii: this._radii(target)};
    }

    _performDrop(window, state, {placement, target, side, join}) {
        const source = state.tree;
        const destination = this._treeFor(placement);

        if (target && !side && !join && source === destination) {
            source.swap(window, target);
            return;
        }

        // Dragging one of two tabs away leaves a window that needs no stack.
        const mates = source?.stackOf(window)?.items.filter(w => w !== window) ?? [];
        source?.remove(window);
        if (join)
            destination.addToStack(window, target);
        else
            destination.insert(window, target, side);
        state.tree = destination;
        if (mates.length === 1 && source.stackOf(mates[0])?.items.length === 1)
            source.toggleStack(mates[0]);

        if (window.get_monitor() !== placement.monitor)
            this._expectOnMonitor(state, placement.monitor);
        // Apply right away, this also moves it to the destination monitor.
        const rect = this._layout(destination, placement.workspace, placement.monitor).get(window);
        window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
    }

    // Starts moving the window of a tab, as if dragged by its title bar.
    _dragTab(window, sprite, time, point) {
        if (Main.modalCount > 0 || !this._treeOf(window))
            return;
        window.activate(time);
        window.begin_grab_op(Meta.GrabOp.MOVING, sprite, time, point);
    }

    // ---- Keyboard swap ---------------------------------------------------

    // The visible tile next to the one of `window`, on any monitor.
    _neighbourTile(window, direction) {
        const from = this._treeOf(window)?.rectOf(window);
        if (!from)
            return null;

        const workspace = global.workspace_manager.get_active_workspace();
        const candidates = [];
        for (const [other, state] of this._windows) {
            const tree = state.tree;
            if (tree?.isActive(other) && !other.minimized && !tree.sameLeaf(window, other) &&
                other.located_on_workspace(workspace))
                candidates.push([other, tree.rectOf(other)]);
        }
        return closestInDirection(from, candidates, direction);
    }

    _swapWindows(a, b) {
        const treeA = this._treeOf(a);
        const treeB = this._treeOf(b);
        if (!treeA || !treeB)
            return;

        const monitorA = this._monitorOf(a, this._windows.get(a));
        const monitorB = this._monitorOf(b, this._windows.get(b));
        const tileA = treeA.stackOf(a)?.items ?? [a];
        const tileB = treeB.stackOf(b)?.items ?? [b];
        swapTiles(treeA, a, treeB, b);

        for (const [windows, tree, from, to] of [
            [tileA, treeB, monitorA, monitorB],
            [tileB, treeA, monitorB, monitorA],
        ]) {
            for (const window of windows) {
                const state = this._windows.get(window);
                state.tree = tree;
                state.target = null;
                if (from !== to)
                    this._expectOnMonitor(state, to);
            }
        }
        this._sync();
        a.activate(global.get_current_time());
    }

    // ---- Keyboard resize -------------------------------------------------

    // Moves one edge of the window, outwards when `amount` is positive.
    _resizeBy(window, edge, amount) {
        const state = this._windows.get(window);
        if (!state)
            return;
        const delta = edge === 'left' || edge === 'top' ? -amount : amount;

        if (state.tree) {
            state.tree.resize(window, {[edge]: delta}, this._settings.get_int('inner-gap'));
            this._applyAll();
            return;
        }

        const rect = copyRect(window.get_frame_rect());
        const [position, size] = edge === 'left' || edge === 'right'
            ? ['x', 'width'] : ['y', 'height'];
        const newSize = Math.max(rect[size] + amount, 100);
        if (edge === 'left' || edge === 'top')
            rect[position] -= newSize - rect[size];
        rect[size] = newSize;
        window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
    }

    // ---- Active hint and tab bars ----------------------------------------

    _queueDecorations() {
        if (this._decorationsId || !this._decorations)
            return;
        this._decorationsId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._decorationsId = 0;
            this._updateDecorations();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Whether decorations can be shown for a window right now.
    _isShown(window) {
        return !window.minimized && !window.is_fullscreen() && !window.is_maximized() &&
            window.located_on_workspace(global.workspace_manager.get_active_workspace()) &&
            !this._animator.isAnimating(window) &&
            !!window.get_compositor_private()?.visible;
    }

    _updateDecorations() {
        const stacks = [];
        for (const monitors of this._trees.values()) {
            for (const tree of monitors.values()) {
                for (const {id, items, active, rect} of tree.stacks()) {
                    if (rect && this._isShown(active) && this._grab?.window !== active)
                        stacks.push({id, windows: items, active, rect, radii: this._radii(active)});
                }
            }
        }
        this._decorations.update({stacks, hint: this._activeHint()});
        this._measureTiles();
    }

    // Measures every visible tile ahead of time, so that the drop preview and
    // the swap highlight have the right corners as soon as they appear.
    _measureTiles() {
        if (!this._settings.get_boolean('auto-corner-radius'))
            return;
        for (const [window, state] of this._windows) {
            if (state.tree?.isActive(window) && this._isShown(window))
                this._corners.radiiFor(window);
        }
    }

    _onCornersMeasured() {
        this._queueDecorations();
        this._swapMode?.refresh();
        if (this._grab && !this._grab.resizing && this._preview)
            this._updatePreview();
    }

    _activeHint() {
        const window = this._resizeMode.window ?? this._swapMode.window ??
            global.display.focus_window;
        if (!this._settings.get_boolean('active-hint') || !window ||
            !this._windows.has(window) || window.is_skip_taskbar() ||
            !this._isShown(window) ||
            !this._isTiledOn(null, window.get_monitor()))
            return null;

        const rect = copyRect(window.get_frame_rect());
        // Surround the tabs too.
        const tree = this._treeOf(window);
        if (tree?.stackOf(window) && this._grab?.window !== window) {
            const tile = tree.rectOf(window);
            rect.height += rect.y - tile.y;
            rect.y = tile.y;
        }
        return {window, rect, radii: this._radii(window)};
    }

    // Corner radii of a window in CSS pixels, clockwise from the top left.
    _radii(window) {
        const fallback = this._settings.get_int('window-corner-radius');
        const detected = this._settings.get_boolean('auto-corner-radius')
            ? this._corners.radiiFor(window) : null;
        if (!detected)
            return [fallback, fallback, fallback, fallback];
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return detected.map(radius => Math.round(radius / scale));
    }

    _updatePreview() {
        const drop = this._findDrop();
        if (!drop) {
            this._hidePreview();
            return;
        }
        if (!this._preview) {
            this._preview = new St.Bin({
                style_class: 'scooch-preview',
                child: new St.Label({style_class: 'osd-window scooch-drop-label'}),
            });
            // Offers stacking as soon as the pointer is over a window.
            this._stackZone = new St.Bin({
                style_class: 'scooch-stack-zone',
                child: new St.Label({text: 'Stack'}),
            });
            Main.layoutManager.uiGroup.add_child(this._preview);
            Main.layoutManager.uiGroup.add_child(this._stackZone);
        }
        const {x, y, width, height} = drop.preview;
        this._preview.set_position(x, y);
        this._preview.set_size(width, height);
        // Same corners as the window underneath.
        const corners = drop.radii.map(r => `${r}px`).join(' ');
        this._preview.style = `border-radius: ${corners}; ` +
            `border-color: ${accentColor()}; background-color: ${accentColor(0.25)};`;
        this._preview.child.text = drop.label ?? '';
        this._preview.child.visible = !!drop.label;

        const {zone, join} = drop;
        this._stackZone.visible = !!zone;
        if (zone) {
            this._stackZone.set_position(zone.x, zone.y);
            this._stackZone.set_size(zone.width, zone.height);
            const [topLeft, topRight] = drop.radii;
            const colors = dialogColors();
            // Filled with the accent when dropping here would stack.
            const background = join ? accentColor(0.95) : colors.background(0.92);
            const text = join ? accentTextColor() : colors.foreground;
            this._stackZone.style = `border-radius: ${topLeft}px ${topRight}px 0px 0px; ` +
                `border-color: ${accentColor()}; ` +
                `background-color: ${background}; color: ${text};`;
        }
    }

    _hidePreview() {
        this._preview?.destroy();
        this._preview = null;
        this._stackZone?.destroy();
        this._stackZone = null;
    }
}
