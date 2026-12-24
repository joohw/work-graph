import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layeredLayout, type LayoutItem, type Point } from '../layout';

function item(id: string, x: number, y: number, width = 100, height = 50): LayoutItem {
  return { id, x, y, width, height };
}

// The items with the positions a layout or a separation gave them.
function placed(items: LayoutItem[], moved: Map<string, Point>): LayoutItem[] {
  return items.map((i) => ({ ...i, ...(moved.get(i.id) ?? {}) }));
}

// True when no two boxes overlap, keeping `gap` between them.
function apart(boxes: LayoutItem[], gap: number): boolean {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const overlapX = Math.min(a.x + a.width, b.x + b.width) + gap - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) + gap - Math.max(a.y, b.y);
      if (overlapX > 0 && overlapY > 0) return false;
    }
  }
  return true;
}

test('a layered layout puts a chain in increasing columns, left to right', () => {
  const items = [item('a', 0, 0), item('b', 0, 200), item('c', 0, 400)];
  const pos = layeredLayout(items, [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'c' },
  ]);
  assert.ok(pos.get('a')!.x < pos.get('b')!.x);
  assert.ok(pos.get('b')!.x < pos.get('c')!.x);
  assert.ok(apart(placed(items, pos), 0));
});

test('a layered layout puts the branches of a diamond in one column, apart from each other', () => {
  const items = [item('a', 0, 0), item('b', 0, 100), item('c', 0, 200), item('d', 0, 300)];
  const pos = layeredLayout(items, [
    { source: 'a', target: 'b' },
    { source: 'a', target: 'c' },
    { source: 'b', target: 'd' },
    { source: 'c', target: 'd' },
  ]);
  assert.equal(pos.get('b')!.x, pos.get('c')!.x);
  assert.notEqual(pos.get('b')!.y, pos.get('c')!.y);
  assert.ok(pos.get('d')!.x > pos.get('b')!.x);
  assert.ok(apart(placed(items, pos), 0));
});

test('a layered layout still places every node of a graph with a cycle', () => {
  const items = [item('a', 0, 0), item('b', 0, 100), item('c', 0, 200)];
  const pos = layeredLayout(items, [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'a' },
    { source: 'b', target: 'c' },
  ]);
  assert.deepEqual([...pos.keys()].sort(), ['a', 'b', 'c']);
  assert.ok(apart(placed(items, pos), 0));
});

test('a layered layout moves standalone and orphan nodes into a leftmost column 0 before the wired flow', () => {
  const items = [
    item('a', 100, 0),
    item('b', 400, 0),
    item('note', 500, 50),
    item('orphan', 300, 200),
  ];
  const links = [{ source: 'a', target: 'b' }];
  const pos = layeredLayout(items, links);
  // Leftmost column starts at the group's left edge (x = 100) and holds both unconnected nodes in top-to-bottom order.
  assert.equal(pos.get('note')!.x, 100);
  assert.equal(pos.get('orphan')!.x, 100);
  assert.ok(pos.get('note')!.y < pos.get('orphan')!.y);
  // Connected entry node `a` shifts to column 1, and `b` to column 2.
  assert.ok(pos.get('note')!.x < pos.get('a')!.x);
  assert.ok(pos.get('a')!.x < pos.get('b')!.x);
  assert.ok(apart(placed(items, pos), 0));

  // Running the layout again on the placed items keeps every node in the exact same spot.
  const again = layeredLayout(placed(items, pos), links);
  assert.deepEqual(again, pos);
});

test('a layered layout stacks all nodes in one column when there are no wires', () => {
  const items = [item('n1', 20, 120), item('n2', 80, 10), item('n3', 40, 60)];
  const pos = layeredLayout(items, []);
  assert.equal(pos.get('n1')!.x, 20);
  assert.equal(pos.get('n2')!.x, 20);
  assert.equal(pos.get('n3')!.x, 20);
  assert.ok(pos.get('n2')!.y < pos.get('n3')!.y && pos.get('n3')!.y < pos.get('n1')!.y);
  assert.ok(apart(placed(items, pos), 0));
});

test('a layered layout with fixed obstacles shifts the arranged group clear of unselected nodes', () => {
  const moving = [item('a', 0, 0), item('b', 0, 100)];
  const fixed = [item('wall', 196, 0, 100, 50)];
  const pos = layeredLayout(moving, [{ source: 'a', target: 'b' }], undefined, fixed);
  const all = [...placed(moving, pos), ...fixed];
  assert.ok(apart(all, 40 - 1e-6), `expected arranged nodes to avoid fixed obstacle: ${JSON.stringify(all)}`);
});

test('a layered layout with surrounding fixed obstacles falls back to per-column clearance', () => {
  const moving = [item('a', 0, 0), item('b', 0, 100)];
  // Bracket fixed nodes on left, right, top, and at the exact target position so no single group shift avoids all of them.
  const fixed = [
    item('wall', 196, 0, 100, 50),
    item('left', -120, 0, 100, 300),
    item('right', 350, 0, 100, 300),
    item('top', 0, -120, 300, 100),
  ];
  const pos = layeredLayout(moving, [{ source: 'a', target: 'b' }], undefined, fixed);
  const all = [...placed(moving, pos), ...fixed];
  assert.ok(apart(all, 0), `expected every arranged node to avoid fixed obstacles: ${JSON.stringify(all)}`);
});
