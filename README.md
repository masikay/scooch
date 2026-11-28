# Scooch

*Windows scooch over to make room.*

Automatic tiling for GNOME Shell 51, modelled on the autotiling of COSMIC desktop.

## Features

- New windows split the focused window along its longer axis (binary tree layout,
  one per workspace and monitor).
- Closing or minimizing a window gives its space to its neighbour.
- Drag a tiled window onto another: drop it on the "Stack" band that appears at
  the top to stack them, on the centre to swap them, or near an edge to split. A
  preview shows the result.
- Resizing with the mouse moves the dividers.
- Any window can be made floating. Dialogs and non resizable windows always float.
- Tiling can be toggled per workspace (keyboard or Quick Settings).
- Window stacks: several windows share one tile, with a tab bar. New windows
  join the focused stack, and windows can be dragged onto it.
- Active window border in the accent color of the shell theme.
- Top bar menu to turn Scooch on and off and to set gaps, border and more.
- Animated geometry changes.
- Keyboard resize mode, for tiled and floating windows.
- Original position, size and maximized state are restored when a window stops
  being tiled: floating, tiling turned off, or extension disabled.

## Top bar menu

The grid icon opens a menu with the master switch, the tiling switch for the
current workspace, sliders for the gaps, border width and corner radius, and the
main options. With the master switch off, windows go back to their original
geometry, the Scooch shortcuts are released and the system ones work as usual.

The border follows the corners of each window: their radius is measured from the
window contents. Turn "Detect corner radius" off to use a fixed radius instead.

All switches are remembered between sessions, including "Tile this workspace"
(by workspace position) and the secondary monitor one (by connector name).

## Multiple monitors

With the GNOME setting "workspaces on the primary display only", the other
monitors do not switch workspaces, so they have a tiling switch of their own,
on by default. Super+Y acts on the monitor of the focused window, and the top
bar menu has a switch for it. "Tile this workspace" and the Quick Settings
toggle only concern the primary monitor.

## Unstacking with the mouse

Drag a tab out of the tab bar: only its window leaves the stack. Drop it near an
edge of the stack to put it beside it, or on another window to split that one or
stack with it. Dropping it on the middle of its own stack changes nothing.

## Shortcuts

| Shortcut | Action |
| --- | --- |
| Super+Enter | Open the terminal |
| Super+B | Open the default web browser |
| Super+F | Open the default file manager |
| Super+Q | Close the window (Alt+F4 keeps working) |
| Super+Y | Toggle tiling on the workspace (or on the secondary monitor) |
| Super+G | Toggle floating for the focused window |
| Super+O | Toggle split orientation |
| Super+D | Stack the focused window, or dissolve its stack |
| Super+Arrows | Move focus (left and right also switch tabs) |
| Super+Shift+Arrows | Move the window (reorders tabs, joins or leaves stacks) |
| Super+Ctrl+Arrows | Resize, moving the window divider in the arrow direction |
| Super+R | Resize mode |
| Super+X | Swap mode: choose another window to swap places with |
| Super+drag | Move a window (GNOME default) |
| Super+middle drag | Resize a window (GNOME default) |

While the extension is enabled, system shortcuts using the same keys (maximize,
half tiling, move to monitor, rotation lock) are removed, and
restored when it is disabled. This can be turned off in the preferences.

With Super+Ctrl+Arrows the effect depends on where the window is: for a window on
the left, Right makes it bigger and Left smaller; for a window on the right it is
the opposite. Up and Down work the same way. Floating windows follow the half of
the screen they are in.

Super+X enters swap mode: the arrows (or H J K L) highlight another tile, on any
monitor, Enter or X swap the two and Escape or a mouse click cancel. Stacks move
as a whole.

Super+R enters resize mode, where the arrows (or H J K L) alone do the same as
Super+Ctrl+Arrows. Escape, Enter or a mouse click leave the mode.

Super+Shift+Arrows towards a side with no window gives the window that whole half
of the screen: for example a window filling the top half can be sent to the left
or right half. Pressed again, it moves on to the next monitor.

To build a stack, drag a window onto the "Stack" band of another one, or press
Super+D on a window. Windows can then be added by dragging them onto its tabs or
its centre, or moved into it with Super+Shift+Arrows.

With the master switch off, none of the shortcuts above is active, the
application ones included.

GNOME has no
default terminal setting: "Automatic" uses `xdg-terminal-exec` when installed,
otherwise Ptyxis, GNOME Console or GNOME Terminal. Another one can be chosen in
the preferences.

## Install

Disable other tiling extensions first (for example Tiling Shell).

```sh
make install
# Log out and back in (required on Wayland), then:
gnome-extensions enable scooch@astolfisullaluna.it
```

Preferences: `gnome-extensions prefs scooch@astolfisullaluna.it`.

Logs: `journalctl -f -o cat /usr/bin/gnome-shell`.

## Development

```sh
make test                    # unit tests for the layout tree
tests/integration/run.sh     # scenarios in an isolated headless GNOME Shell
SCOOCH_SCENARIO=monitors tests/integration/run.sh   # two monitors
SCOOCH_SCENARIO=crossing tests/integration/run.sh   # moves between monitors
```

## Known limitations

- Saved geometry and per window floating last for the current session only.
- A window that is fullscreen while the extension is disabled is not restored.
- Stacks are dissolved when tiling is turned off.

## License

Copyright (C) 2026 Paolo Astolfi

Scooch is free software: you can redistribute it and/or modify it under the
terms of the GNU General Public License as published by the Free Software
Foundation, either version 2 of the License, or (at your option) any later
version. It is distributed without any warranty. See [LICENSE](LICENSE).

SPDX-License-Identifier: GPL-2.0-or-later
