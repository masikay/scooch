// Unit tests for the layout tree. Run with: gjs -m tests/tree.test.js

import System from 'system';

import {Tree, swapTiles} from '../lib/tree.js';

const AREA = {x: 0, y: 0, width: 1000, height: 600};
let failures = 0;

function equal(actual, expected, message) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
        failures++;
        printerr(`FAIL ${message}\n  expected ${e}\n  actual   ${a}`);
    }
}

const rect = (x, y, width, height) => ({x, y, width, height});

function build(...items) {
    const tree = new Tree();
    let previous = null;
    for (const item of items) {
        tree.layout(AREA);
        tree.insert(item, previous);
        previous = item;
    }
    tree.layout(AREA);
    return tree;
}

const rects = (tree, ...items) => items.map(i => tree.rectOf(i));

let tree = build('a', 'b', 'c');
equal(rects(tree, 'a', 'b', 'c'),
    [rect(0, 0, 500, 600), rect(500, 0, 500, 300), rect(500, 300, 500, 300)],
    'splits follow the longer axis');

tree.remove('b');
tree.layout(AREA);
equal(rects(tree, 'a', 'c'), [rect(0, 0, 500, 600), rect(500, 0, 500, 600)],
    'sibling takes the freed space');

tree = build('a', 'b');
tree.layout(AREA, {inner: 10, outer: 20});
equal(rects(tree, 'a', 'b'), [rect(20, 20, 475, 560), rect(505, 20, 475, 560)], 'gaps');

tree = build('a', 'b', 'c');
tree.resize('a', {right: 100});
tree.layout(AREA);
equal(rects(tree, 'a', 'b'), [rect(0, 0, 600, 600), rect(600, 0, 400, 300)], 'resize right edge');

tree.resize('c', {left: -100, top: -60});
tree.layout(AREA);
equal(rects(tree, 'a', 'c'), [rect(0, 0, 500, 600), rect(500, 240, 500, 360)],
    'resize from the second child of nested splits');

tree = build('a', 'b');
tree.resize('a', {left: 50});
tree.layout(AREA);
equal(tree.rectOf('a'), rect(0, 0, 500, 600), 'screen edges cannot be resized');

tree = build('a', 'b', 'c');
equal(['left', 'right', 'top', 'bottom'].map(edge => tree.hasDivider('b', edge)),
    [true, false, false, true], 'movable edges');

tree = build('a', 'b', 'c');
equal([tree.findInDirection('a', 'right'), tree.findInDirection('c', 'up'),
    tree.findInDirection('c', 'left'), tree.findInDirection('a', 'left')],
['b', 'b', 'a', null], 'directional lookup');

tree.move('c', 'up');
tree.layout(AREA);
equal(tree.rectOf('c'), rect(500, 0, 500, 300), 'move swaps siblings');

tree = build('a', 'b', 'c');
equal(tree.move('c', 'left'), true, 'move into another group');
tree.layout(AREA);
equal([tree.size, tree.rectOf('b')], [3, rect(500, 0, 500, 600)], 'old group collapses');
equal(tree.rectOf('c').x < 500, true, 'moved to the left half');

tree = build('a', 'b');
tree.toggleOrientation('a');
tree.layout(AREA);
equal(rects(tree, 'a', 'b'), [rect(0, 0, 1000, 300), rect(0, 300, 1000, 300)], 'toggle orientation');

tree = build('a');
tree.insert('b', 'a', 'left');
tree.layout(AREA);
equal(rects(tree, 'b', 'a'), [rect(0, 0, 500, 600), rect(500, 0, 500, 600)], 'insert on a side');

tree = build('a', 'b');
tree.layout(AREA, {}, item => item === 'b' ? {width: 700, height: 0} : null);
equal(tree.rectOf('b'), rect(300, 0, 700, 600), 'minimum size is honoured');

tree.remove('a');
tree.remove('b');
equal([tree.size, tree.root], [0, null], 'empty tree');

// Moving where there is no window takes that half of the screen.
const halves = () => {
    const t = build('a', 'b');
    t.toggleOrientation('a');
    t.layout(AREA);
    return t;
};
tree = halves();
equal(tree.move('a', 'left'), true, 'top half can move left');
tree.layout(AREA);
equal(rects(tree, 'a', 'b'), [rect(0, 0, 500, 600), rect(500, 0, 500, 600)], 'left and right halves');
equal(tree.move('a', 'left'), false, 'already there: left to the caller');

tree = halves();
tree.move('a', 'right');
tree.layout(AREA);
equal(rects(tree, 'a', 'b'), [rect(500, 0, 500, 600), rect(0, 0, 500, 600)], 'top half moved right');
tree.move('a', 'up');
tree.layout(AREA);
equal(rects(tree, 'a', 'b'), [rect(0, 0, 1000, 300), rect(0, 300, 1000, 300)], 'and back up');

tree = build('a', 'b', 'c');
tree.move('c', 'down');
tree.layout(AREA);
equal(rects(tree, 'a', 'b', 'c'),
    [rect(0, 0, 500, 300), rect(500, 0, 500, 300), rect(0, 300, 1000, 300)],
    'a nested window can take the whole bottom half');

tree = build('a');
equal(tree.move('a', 'left'), false, 'a lone window has nowhere to go');

// Stacks
tree = build('a', 'b');
tree.toggleStack('b');
tree.insert('c', 'b');
tree.layout(AREA, {tab: 30});
equal([tree.stackOf('c').items, tree.stackOf('c').active, tree.size], [['b', 'c'], 'c', 3],
    'a new window joins the focused stack');
equal(tree.rectOf('c'), rect(500, 0, 500, 600), 'stack tile keeps its area');
equal(tree.layout(AREA, {tab: 30}).get('b'), rect(500, 30, 500, 570), 'room for the tabs');
equal([tree.itemAt(700, 10), tree.itemAt(700, 10, 'c'), tree.itemAt(100, 10, 'a')],
    ['c', 'b', null], 'hit testing');
equal(tree.findInDirection('a', 'right'), 'c', 'direction lands on the visible tab');

tree.move('c', 'left');
equal(tree.stackOf('c').items, ['c', 'b'], 'move reorders tabs');
tree.move('c', 'left');
tree.layout(AREA, {tab: 30});
equal([tree.stackOf('c'), tree.stackOf('b').items, tree.rectOf('c').x < tree.rectOf('b').x],
    [null, ['b'], true], 'move past the end leaves the stack');
tree.move('c', 'right');
equal(tree.stackOf('b').items, ['b', 'c'], 'moving into a stack joins it');

tree.remove('c');
equal([tree.stackOf('b').items, tree.stackOf('b').active], [['b'], 'b'], 'closing a tab');
tree.addToStack('a', 'b');
tree.layout(AREA, {tab: 30});
equal(tree.rectOf('a'), rect(0, 0, 1000, 600), 'old tile collapses when stacking');
tree.toggleStack('a');
tree.layout(AREA, {tab: 30});
equal([tree.stackOf('a'), rects(tree, 'a', 'b')],
    [null, [rect(0, 0, 500, 600), rect(500, 0, 500, 600)]], 'unstack spreads the windows');

tree = build('a', 'b', 'c');
tree.toggleStack('c');
tree.addToStack('b', 'c');
tree.layout(AREA, {tab: 30});
tree.swap('a', 'b');
equal([tree.stackOf('a'), tree.stackOf('c').items], [null, ['c', 'b']], 'swapping moves whole stacks');

// Swapping tiles, also between two trees.
tree = build('a', 'b');
const second = build('c', 'd');
second.toggleStack('d');
second.addToStack('c', 'd');
swapTiles(tree, 'a', second, 'c');
tree.layout(AREA);
second.layout(AREA);
equal([tree.stackOf('c').items, tree.has('a'), second.has('a'), second.stackOf('a'), tree.size, second.size],
    [['d', 'c'], false, true, null, 3, 1], 'swap across trees moves whole stacks');
swapTiles(tree, 'c', tree, 'd');
equal(tree.stackOf('c').items, ['d', 'c'], 'tabs of one tile are not swapped');

print(failures ? `${failures} failure(s)` : 'All tree tests passed');
System.exit(failures ? 1 : 0);
