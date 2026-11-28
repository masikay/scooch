# Scooch

*Windows scooch over to make room.*

Automatic tiling for GNOME Shell 51, modelled on the autotiling of COSMIC desktop.

## Features

- New windows split the focused window along its longer axis (binary tree layout,
  one per workspace and monitor).
- Closing or minimizing a window gives its space to its neighbour.
- Move, resize, swap and stack windows with the mouse or the keyboard.
- Window stacks: several windows share one tile, with a tab bar.
- Floating windows, per window or by application. Dialogs and non resizable
  windows always float.
- Tiling can be turned off per workspace, per secondary monitor or altogether.
- Original position, size and maximized state are restored when a window stops
  being tiled: floating, tiling turned off, or extension disabled.
- Active window border in the accent color of the shell theme.
- Animated geometry changes.
- Top bar menu, Quick Settings toggle and preferences window.
- Shortcuts to open the terminal, web browser and file manager.

## Install

Disable other tiling extensions first (for example Tiling Shell).

```sh
make install
# Log out and back in (required on Wayland), then:
gnome-extensions enable scooch@astolfisullaluna.it
```

To update, run `make install` again and log out and back in.

Preferences: `gnome-extensions prefs scooch@astolfisullaluna.it`.

## Shortcuts

| Shortcut | Action |
| --- | --- |
| Super+K | Show all shortcuts in a popup (any key or click closes it) |
| Super+Enter | Open the terminal |
| Super+B | Open the default web browser |
| Super+F | Open the default file manager |
| Super+Q | Close the window (Alt+F4 keeps working) |
| Super+Y | Toggle tiling on the workspace (or on the secondary monitor) |
| Super+G | Toggle floating for the focused window |
| Super+O | Toggle split orientation |
| Super+D | Stack the focused window, or dissolve its stack |
| Super+Arrows | Move focus (left and right also switch tabs) |
| Super+Shift+Arrows | Move the window |
| Super+Ctrl+Arrows | Resize the window |
| Super+R | Resize mode |
| Super+X | Swap mode |
| Super+drag | Move a window (GNOME default) |
| Super+middle drag | Resize a window (GNOME default) |

While the extension is enabled, system shortcuts using the same keys (maximize,
half tiling, move to monitor, rotation lock) are removed, and restored when it
is disabled. This can be turned off in the preferences. With the master switch
off, none of the Scooch shortcuts is active, the application ones included.

GNOME has no default terminal setting: "Automatic" uses `xdg-terminal-exec` when
installed, otherwise Ptyxis, GNOME Console or GNOME Terminal. Another one can be
chosen in the preferences.

## Moving, resizing and swapping

**Mouse.** Drag a tiled window onto another: drop it on the "Stack" band that
appears at the top to stack them, on the centre to swap them, or near an edge to
split. A preview shows the result. Resizing a window moves the dividers.

**Super+Shift+Arrows** moves the window towards a neighbour. Towards a side with
no window it gives the window that whole half of the screen: for example a
window filling the top half can be sent to the left or right half. Pressed
again, it moves on to the next monitor. Windows that are not tiled go straight
to the next monitor.

**Super+Ctrl+Arrows** moves the divider of the window in the arrow direction: for
a window on the left, Right makes it bigger and Left smaller; for a window on the
right it is the opposite. Up and Down work the same way. Floating windows follow
the half of the screen they are in.

**Super+R** enters resize mode, where the arrows (or H J K L) alone do the same
as Super+Ctrl+Arrows. Escape, Enter or a mouse click leave the mode.

**Super+X** enters swap mode: the arrows (or H J K L) highlight another tile, on
any monitor, Enter or X swap the two and Escape or a mouse click cancel. Stacks
move as a whole. Floating and maximized windows cannot be swapped this way.

## Stacks

To build a stack, drag a window onto the "Stack" band of another one, or press
Super+D on a window. Then:

- new windows join the focused stack;
- more windows can be dragged onto its tabs, band or centre, or moved into it
  with Super+Shift+Arrows;
- click a tab or use Super+Left/Right to switch, the cross on a tab closes it;
- Super+Shift+Left/Right reorder the tabs, and past the end take the window out,
  as do Super+Shift+Up/Down;
- Super+D spreads all the windows back into tiles.

**Unstacking with the mouse.** Drag a tab out of the tab bar: only its window
leaves the stack. Drop it near an edge of the stack to put it beside it, or on
another window to split that one or stack with it. Dropping it on the middle of
its own stack changes nothing. A stack left with a single window by dragging is
removed, tab bar included. After closing, minimizing or moving a window out with
the keyboard, a stack with one tab remains.

## Floating windows

Super+G makes the focused window floating, or tiles it again. Applications that
should never be tiled can be listed by window class under "Floating exceptions"
in the preferences. Floating windows are kept on top, unless turned off.

## Top bar menu

The grid icon opens a menu with the master switch, the tiling switch for the
current workspace (and secondary monitor), sliders for the gaps, border width and
corner radius, and the main options. With the master switch off, windows go back
to their original geometry and the system shortcuts work as usual.

All switches are remembered between sessions, including "Tile this workspace"
(by workspace position) and the secondary monitor one (by connector name).

The active window border, the drop preview and the swap highlight follow the
corners of each window: their radius is measured from the window contents. Turn
"Detect corner radius" off to use a fixed radius instead.

## Multiple monitors

With the GNOME setting "workspaces on the primary display only", the other
monitors do not switch workspaces, so they have a tiling switch of their own,
on by default. Super+Y acts on the monitor of the focused window, and the top
bar menu has a switch for it. "Tile this workspace" and the Quick Settings
toggle only concern the primary monitor.

## Development

```sh
make test                    # unit tests for the layout tree
tests/integration/run.sh     # scenarios in an isolated headless GNOME Shell
SCOOCH_SCENARIO=monitors tests/integration/run.sh   # two monitors
SCOOCH_SCENARIO=crossing tests/integration/run.sh   # moves between monitors
```

Logs: `journalctl -f -o cat /usr/bin/gnome-shell`.

## Known limitations

- Saved geometry and per window floating last for the current session only.
- A window that is fullscreen while the extension is disabled is not restored.
- Stacks are dissolved when tiling is turned off.
- Corner detection can take a few seconds after a window opens or changes size.

## License

Copyright (C) 2026 Paolo Astolfi

Scooch is free software: you can redistribute it and/or modify it under the
terms of the GNU General Public License as published by the Free Software
Foundation, either version 2 of the License, or (at your option) any later
version. It is distributed without any warranty. See [LICENSE](LICENSE).

SPDX-License-Identifier: GPL-2.0-or-later
