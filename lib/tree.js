// SPDX-FileCopyrightText: 2026 Paolo Astolfi
// SPDX-License-Identifier: GPL-2.0-or-later

// Binary space partitioning layout tree.
// This module has no GNOME dependencies so it can be unit tested on its own.
//
// An "item" is any object used as an identity (a Meta.Window in the shell).
// A leaf holds one item, or several when it is a stack: the items then share
// the same space, one of them is the active one, and room is left for tabs.
// A split with orientation HORIZONTAL places its children side by side,
// a split with orientation VERTICAL stacks them on top of each other.

export const HORIZONTAL = 'horizontal';
export const VERTICAL = 'vertical';

const MIN_RATIO = 0.1;
const MAX_RATIO = 0.9;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

class Leaf {
    constructor(item) {
        this.items = [item];
        this.active = item;
        this.stacked = false;
        this.parent = null;
        this.rect = null;
    }
}

class Split {
    constructor(orientation, first, second) {
        this.orientation = orientation;
        this.ratio = 0.5;
        this.children = [first, second];
        this.parent = null;
        this.rect = null;
        first.parent = this;
        second.parent = this;
    }
}

export class Tree {
    constructor() {
        this.root = null;
        this._leaves = new Map();
    }

    get size() {
        return this._leaves.size;
    }

    items() {
        return [...this._leaves.keys()];
    }

    has(item) {
        return this._leaves.has(item);
    }

    // The whole area of the leaf, tabs included.
    rectOf(item) {
        return this._leaves.get(item)?.rect ?? null;
    }

    stackOf(item) {
        const leaf = this._leaves.get(item);
        return leaf?.stacked ? {id: leaf, items: [...leaf.items], active: leaf.active} : null;
    }

    stacks() {
        return this._allLeaves()
            .filter(leaf => leaf.stacked)
            .map(leaf => ({id: leaf, items: [...leaf.items], active: leaf.active, rect: leaf.rect}));
    }

    sameLeaf(a, b) {
        const leaf = this._leaves.get(a);
        return !!leaf && leaf === this._leaves.get(b);
    }

    isActive(item) {
        return this._leaves.get(item)?.active === item;
    }

    // The item shown at a point, or another member of the same stack when the
    // visible one is `exclude`.
    itemAt(x, y, exclude = null) {
        for (const leaf of this._allLeaves()) {
            const r = leaf.rect;
            if (r && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
                return leaf.active !== exclude
                    ? leaf.active
                    : leaf.items.find(item => item !== exclude) ?? null;
            }
        }
        return null;
    }

    activate(item) {
        const leaf = this._leaves.get(item);
        if (leaf)
            leaf.active = item;
    }

    // Splits the leaf of `target` to make room for `item`. When `side`
    // ('left', 'right', 'top', 'bottom') is not given, a stacked target takes
    // the item as a new tab, otherwise the target is split along its longer
    // axis and the new item goes second.
    insert(item, target = null, side = null) {
        if (this._leaves.has(item))
            return;

        if (!this.root) {
            this.root = new Leaf(item);
            this._leaves.set(item, this.root);
            return;
        }

        const targetLeaf = this._leaves.get(target) ?? [...this._leaves.values()].at(-1);
        if (!side && targetLeaf.stacked) {
            this._join(item, targetLeaf);
            return;
        }

        const leaf = new Leaf(item);
        this._leaves.set(item, leaf);

        let orientation;
        if (side) {
            orientation = side === 'left' || side === 'right' ? HORIZONTAL : VERTICAL;
        } else {
            const rect = targetLeaf.rect;
            orientation = !rect || rect.width >= rect.height ? HORIZONTAL : VERTICAL;
        }

        const parent = targetLeaf.parent;
        const before = side === 'left' || side === 'top';
        const split = before
            ? new Split(orientation, leaf, targetLeaf)
            : new Split(orientation, targetLeaf, leaf);
        this._replace(parent, targetLeaf, split);

        // Keep an approximate rect so that consecutive inserts made before
        // the next layout() still pick a sensible orientation.
        const rect = targetLeaf.rect;
        if (rect) {
            split.rect = rect;
            const half = orientation === HORIZONTAL
                ? {...rect, width: rect.width / 2}
                : {...rect, height: rect.height / 2};
            leaf.rect = half;
            targetLeaf.rect = half;
        }
    }

    // Puts `item` in the same stack as `target`.
    addToStack(item, target) {
        if (item === target || this.sameLeaf(item, target) || !this._leaves.has(target))
            return;
        this.remove(item);
        const leaf = this._leaves.get(target);
        leaf.stacked = true;
        this._join(item, leaf);
    }

    // Turns the leaf of `item` into a stack, or spreads a stack back into
    // separate tiles.
    toggleStack(item) {
        const leaf = this._leaves.get(item);
        if (!leaf)
            return;

        leaf.active = item;
        if (!leaf.stacked) {
            leaf.stacked = true;
            return;
        }

        const others = leaf.items.filter(other => other !== item);
        leaf.stacked = false;
        leaf.items = [item];
        others.forEach(other => this._leaves.delete(other));
        let previous = item;
        for (const other of others) {
            this.insert(other, previous);
            previous = other;
        }
    }

    // The next tab of a stack, or null at the ends and outside stacks.
    neighbourTab(item, direction) {
        const leaf = this._leaves.get(item);
        const step = {left: -1, right: 1}[direction];
        if (!leaf || !step)
            return null;
        return leaf.items[leaf.items.indexOf(item) + step] ?? null;
    }

    // The sibling of a removed leaf takes over the space of the parent.
    remove(item) {
        const leaf = this._leaves.get(item);
        if (!leaf)
            return;
        this._leaves.delete(item);

        if (leaf.items.length > 1) {
            const index = leaf.items.indexOf(item);
            leaf.items.splice(index, 1);
            if (leaf.active === item)
                leaf.active = leaf.items[Math.min(index, leaf.items.length - 1)];
            return;
        }

        const parent = leaf.parent;
        if (!parent) {
            this.root = null;
            return;
        }

        const sibling = parent.children.find(child => child !== leaf);
        this._replace(parent.parent, parent, sibling);
    }

    // Swaps the tiles of two items. Inside a stack it reorders the tabs.
    swap(a, b) {
        const leafA = this._leaves.get(a);
        const leafB = this._leaves.get(b);
        if (!leafA || !leafB || a === b)
            return;

        if (leafA === leafB) {
            const i = leafA.items.indexOf(a);
            const j = leafA.items.indexOf(b);
            [leafA.items[i], leafA.items[j]] = [b, a];
            return;
        }

        for (const key of ['items', 'active', 'stacked'])
            [leafA[key], leafB[key]] = [leafB[key], leafA[key]];
        for (const leaf of [leafA, leafB])
            leaf.items.forEach(item => this._leaves.set(item, leaf));
    }

    toggleOrientation(item) {
        const split = this._leaves.get(item)?.parent;
        if (split)
            split.orientation = split.orientation === HORIZONTAL ? VERTICAL : HORIZONTAL;
    }

    // Computes the rectangle of every item inside `area`.
    // `minSize(item)` may return {width, height} to keep splits from making
    // a window smaller than it is able to be.
    layout(area, {inner = 0, outer = 0, tab = 0} = {}, minSize = null) {
        const result = new Map();
        if (!this.root)
            return result;

        const measure = node => {
            if (node instanceof Leaf) {
                const sizes = node.items.map(item => minSize?.(item));
                const header = node.stacked ? tab : 0;
                return {
                    width: Math.max(...sizes.map(s => s?.width ?? 0)),
                    height: Math.max(...sizes.map(s => s?.height ?? 0)) + header,
                };
            }
            const [a, b] = node.children.map(measure);
            return node.orientation === HORIZONTAL
                ? {width: a.width + b.width + inner, height: Math.max(a.height, b.height)}
                : {width: Math.max(a.width, b.width), height: a.height + b.height + inner};
        };

        const place = (node, rect) => {
            node.rect = rect;
            if (node instanceof Leaf) {
                const content = node.stacked
                    ? {...rect, y: rect.y + tab, height: Math.max(rect.height - tab, 1)}
                    : rect;
                node.items.forEach(item => result.set(item, content));
                return;
            }

            const horizontal = node.orientation === HORIZONTAL;
            const dimension = horizontal ? 'width' : 'height';
            const available = Math.max(rect[dimension] - inner, 0);
            const [minFirst, minSecond] = node.children.map(c => measure(c)[dimension]);

            let first = Math.round(available * node.ratio);
            if (minFirst + minSecond <= available)
                first = clamp(first, minFirst, available - minSecond);
            const second = available - first;

            const [a, b] = node.children;
            if (horizontal) {
                place(a, {x: rect.x, y: rect.y, width: first, height: rect.height});
                place(b, {x: rect.x + first + inner, y: rect.y, width: second, height: rect.height});
            } else {
                place(a, {x: rect.x, y: rect.y, width: rect.width, height: first});
                place(b, {x: rect.x, y: rect.y + first + inner, width: rect.width, height: second});
            }
        };

        place(this.root, {
            x: area.x + outer,
            y: area.y + outer,
            width: Math.max(area.width - 2 * outer, 1),
            height: Math.max(area.height - 2 * outer, 1),
        });
        return result;
    }

    // Moves the dividers around `item` after the user resized it. Each delta
    // is the movement of that edge in pixels (positive means right or down).
    resize(item, {left = 0, right = 0, top = 0, bottom = 0}, inner = 0) {
        this._moveEdge(item, HORIZONTAL, 1, left, inner);
        this._moveEdge(item, HORIZONTAL, 0, right, inner);
        this._moveEdge(item, VERTICAL, 1, top, inner);
        this._moveEdge(item, VERTICAL, 0, bottom, inner);
    }

    // Whether an edge ('left', 'right', 'top', 'bottom') of the item has a
    // neighbour, that is, whether it can be moved.
    hasDivider(item, edge) {
        const orientation = edge === 'left' || edge === 'right' ? HORIZONTAL : VERTICAL;
        const childIndex = edge === 'right' || edge === 'bottom' ? 0 : 1;
        return !!this._divider(item, orientation, childIndex);
    }

    // Returns the visible item of the closest tile in `direction`
    // ('left', 'right', 'up', 'down').
    findInDirection(item, direction) {
        const own = this._leaves.get(item);
        if (!own?.rect)
            return null;

        const candidates = this._allLeaves()
            .filter(leaf => leaf !== own && leaf.rect)
            .map(leaf => [leaf.active, leaf.rect]);
        return closestInDirection(own.rect, candidates, direction);
    }

    // Moves an item towards `direction`. With no window on that side, the item
    // takes that half of the whole area. Returns false when it already has it,
    // so that the caller can move it further (to another monitor).
    move(item, direction) {
        const leaf = this._leaves.get(item);
        if (!leaf)
            return false;

        // Inside a stack: reorder the tabs, then leave the stack at its ends.
        if (leaf.items.length > 1) {
            const tab = this.neighbourTab(item, direction);
            if (tab) {
                this.swap(item, tab);
            } else {
                const mate = leaf.items.find(other => other !== item);
                const side = {up: 'top', down: 'bottom'}[direction] ?? direction;
                this.remove(item);
                this.insert(item, mate, side);
            }
            return true;
        }

        const target = this.findInDirection(item, direction);
        if (!target)
            return this._moveToSide(leaf, direction);

        const targetLeaf = this._leaves.get(target);
        if (targetLeaf.stacked) {
            this.addToStack(item, target);
            return true;
        }
        if (leaf.parent === targetLeaf.parent) {
            this.swap(item, target);
            return true;
        }

        // Join the group of the neighbour, on the side we are coming from.
        const rect = targetLeaf.rect;
        const side = rect.width >= rect.height
            ? (direction === 'right' ? 'left' : 'right')
            : (direction === 'down' ? 'top' : 'bottom');
        this.remove(item);
        this.insert(item, target, side);
        this._leaves.get(item).stacked = leaf.stacked;
        return true;
    }

    // Gives a leaf a whole side of the tree, the rest takes the other one.
    _moveToSide(leaf, direction) {
        const orientation = direction === 'left' || direction === 'right' ? HORIZONTAL : VERTICAL;
        const first = direction === 'left' || direction === 'up';
        const parent = leaf.parent;
        if (!parent || (parent === this.root && parent.orientation === orientation &&
            parent.children[first ? 0 : 1] === leaf))
            return false;

        // The sibling takes over the space the leaf leaves behind.
        const sibling = parent.children.find(child => child !== leaf);
        this._replace(parent.parent, parent, sibling);

        const rest = this.root;
        this.root = first
            ? new Split(orientation, leaf, rest)
            : new Split(orientation, rest, leaf);
        return true;
    }

    _allLeaves() {
        return [...new Set(this._leaves.values())];
    }

    _join(item, leaf) {
        leaf.items.splice(leaf.items.indexOf(leaf.active) + 1, 0, item);
        leaf.active = item;
        this._leaves.set(item, leaf);
    }

    _replace(parent, oldNode, newNode) {
        newNode.parent = parent;
        if (parent)
            parent.children[parent.children.indexOf(oldNode)] = newNode;
        else
            this.root = newNode;

        // new Split() has already claimed oldNode as its child.
        if (newNode instanceof Split && newNode.children.includes(oldNode))
            oldNode.parent = newNode;
    }

    // Moves the closest divider of the given orientation that has `item` in
    // its child number `childIndex`.
    _moveEdge(item, orientation, childIndex, delta, inner) {
        if (!delta)
            return;

        const split = this._divider(item, orientation, childIndex);
        if (!split)
            return;
        const dimension = orientation === HORIZONTAL ? 'width' : 'height';
        const available = (split.rect?.[dimension] ?? 0) - inner;
        if (available > 0)
            split.ratio = clamp(split.ratio + delta / available, MIN_RATIO, MAX_RATIO);
    }

    _divider(item, orientation, childIndex) {
        let node = this._leaves.get(item);
        while (node?.parent) {
            const split = node.parent;
            if (split.orientation === orientation && split.children[childIndex] === node)
                return split;
            node = split;
        }
        return null;
    }
}

// Exchanges the tiles of two items, which may be in different trees. Stacks
// move as a whole.
export function swapTiles(treeA, a, treeB, b) {
    if (treeA === treeB) {
        if (!treeA.sameLeaf(a, b))
            treeA.swap(a, b);
        return;
    }
    const leafA = treeA._leaves.get(a);
    const leafB = treeB._leaves.get(b);
    if (!leafA || !leafB)
        return;

    leafA.items.forEach(item => treeA._leaves.delete(item));
    leafB.items.forEach(item => treeB._leaves.delete(item));
    for (const key of ['items', 'active', 'stacked'])
        [leafA[key], leafB[key]] = [leafB[key], leafA[key]];
    leafA.items.forEach(item => treeA._leaves.set(item, leafA));
    leafB.items.forEach(item => treeB._leaves.set(item, leafB));
}

// `candidates` is a list of [item, rect] pairs.
export function closestInDirection(from, candidates, direction) {
    const horizontal = direction === 'left' || direction === 'right';
    const forward = direction === 'right' || direction === 'down';
    const [pos, size, crossPos, crossSize] = horizontal
        ? ['x', 'width', 'y', 'height']
        : ['y', 'height', 'x', 'width'];
    const center = rect => rect[pos] + rect[size] / 2;

    let best = null;
    for (const [item, rect] of candidates) {
        const ahead = forward ? center(rect) - center(from) : center(from) - center(rect);
        const overlap = Math.min(from[crossPos] + from[crossSize], rect[crossPos] + rect[crossSize]) -
            Math.max(from[crossPos], rect[crossPos]);
        if (ahead <= 0 || overlap <= 0)
            continue;

        const distance = Math.max(0, forward
            ? rect[pos] - (from[pos] + from[size])
            : from[pos] - (rect[pos] + rect[size]));
        if (!best || distance < best.distance ||
            (distance === best.distance && overlap > best.overlap))
            best = {item, distance, overlap};
    }
    return best?.item ?? null;
}
