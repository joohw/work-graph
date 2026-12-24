import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeWire, wirePath, type ObstacleBox } from './route';

type P = { x: number; y: number };

function octilinear(a: P, b: P): boolean {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  return dx < 1e-6 || dy < 1e-6 || Math.abs(dx - dy) < 1e-6;
}

function hitsInterior(a: P, b: P, box: ObstacleBox): boolean {
  const eps = 1e-6;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < eps) return q > 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return (
    clip(-dx, a.x - box.x) &&
    clip(dx, box.x + box.width - a.x) &&
    clip(-dy, a.y - box.y) &&
    clip(dy, box.y + box.height - a.y) &&
    t0 < t1 - eps
  );
}

function assertValidWire(route: P[], source: P, target: P, obstacles: readonly ObstacleBox[]) {
  assert.ok(route.length >= 2);
  assert.deepEqual(route[0], source);
  assert.deepEqual(route.at(-1), target);
  assert.equal(route[0].y, route[1].y, 'the wire leaves the source horizontally');
  assert.ok(route[1].x > route[0].x, 'the wire leaves the source to the right');
  assert.equal(route.at(-2)?.y, route.at(-1)?.y, 'the wire enters the target horizontally');
  assert.ok(route.at(-1)!.x > route.at(-2)!.x, 'the wire enters the target from the left');
  for (let k = 0; k < route.length - 1; k++) {
    assert.ok(octilinear(route[k], route[k + 1]), `segment ${k} of ${JSON.stringify(route)} is not octilinear`);
    for (const box of obstacles) {
      assert.equal(
        hitsInterior(route[k], route[k + 1], box),
        false,
        `segment ${k} (${JSON.stringify(route[k])} -> ${JSON.stringify(route[k + 1])}) cuts through ${box.id ?? JSON.stringify(box)}`,
      );
    }
  }
}

test('ports at the same height are joined by one straight segment', () => {
  assert.deepEqual(routeWire({ x: 0, y: 50 }, { x: 300, y: 50 }), [
    { x: 0, y: 50 },
    { x: 300, y: 50 },
  ]);
});

test('a sideways shift is a 45° run between two equal horizontal runs', () => {
  assert.deepEqual(routeWire({ x: 0, y: 50 }, { x: 300, y: 90 }), [
    { x: 0, y: 50 },
    { x: 130, y: 50 },
    { x: 170, y: 90 },
    { x: 300, y: 90 },
  ]);
});

test('without room for the 45° run, the wire steps at right angles', () => {
  assert.deepEqual(routeWire({ x: 0, y: 0 }, { x: 30, y: 200 }), [
    { x: 0, y: 0 },
    { x: 15, y: 0 },
    { x: 15, y: 200 },
    { x: 30, y: 200 },
  ]);
});

test('every route is at 0, 45 or 90 degrees and leaves and enters its ports sideways', () => {
  const cases: [P, P][] = [
    [
      { x: 0, y: 50 },
      { x: 400, y: 150 },
    ],
    [
      { x: 0, y: 50 },
      { x: 30, y: 200 },
    ],
    [
      { x: 500, y: 0 },
      { x: 100, y: -300 },
    ],
  ];
  for (const [source, target] of cases) {
    const route = routeWire(source, target);
    for (let k = 0; k < route.length - 1; k++) {
      assert.ok(octilinear(route[k], route[k + 1]), `segment ${k} of ${JSON.stringify(route)} is not at 0, 45 or 90 degrees`);
    }
    assert.deepEqual(route[0], source);
    assert.deepEqual(route.at(-1), target);
    assert.equal(route[0].y, route[1].y, 'the wire leaves the source horizontally');
    assert.equal(route.at(-2)?.y, route.at(-1)?.y, 'the wire enters the target horizontally');
  }
});

test('wirePath rounds each corner of the route', () => {
  assert.equal(wirePath([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }]), 'M 0 0 L 32 0 Q 40 0 40 8 L 40 40');
  assert.equal(wirePath([]), '');
});

test('routeWire avoids an intermediate node blocking a horizontal wire', () => {
  const obstacles: ObstacleBox[] = [
    { id: 'a', x: 0, y: 0, width: 260, height: 80 },
    { id: 'b', x: 356, y: 0, width: 260, height: 80 },
    { id: 'c', x: 712, y: 0, width: 260, height: 80 },
  ];
  const source = { x: 260, y: 40 };
  const target = { x: 712, y: 40 };
  const route = routeWire(source, target, obstacles, { sourceId: 'a', targetId: 'c' });
  assertValidWire(route, source, target, obstacles);
  assert.ok(route.length > 2, 'wire must detour around intermediate node b');
});

test('routeWire glides through an open horizontal lane between two stacked nodes', () => {
  const obstacles: ObstacleBox[] = [
    { id: 'a', x: 0, y: 40, width: 260, height: 80 },
    { id: 'b1', x: 356, y: 0, width: 260, height: 80 },
    { id: 'b2', x: 356, y: 120, width: 260, height: 80 },
    { id: 'c', x: 712, y: 40, width: 260, height: 80 },
  ];
  const source = { x: 260, y: 80 };
  const target = { x: 712, y: 80 };
  const route = routeWire(source, target, obstacles, { sourceId: 'a', targetId: 'c' });
  assertValidWire(route, source, target, obstacles);
  // Gap between b1 (bottom = 80) and b2 (top = 120) lets the wire thread between them rather than going around the pair.
  assert.ok(
    route.some((p) => p.y >= 96 && p.y <= 104),
    `expected wire to pass cleanly between b1 and b2: ${JSON.stringify(route)}`,
  );
});

test('routeWire routes backwards wires around source, target, and intermediate nodes', () => {
  const obstacles: ObstacleBox[] = [
    { id: 'a', x: 0, y: 0, width: 260, height: 80 },
    { id: 'b', x: 356, y: 0, width: 260, height: 80 },
    { id: 'c', x: 712, y: 0, width: 260, height: 80 },
  ];
  const source = { x: 972, y: 40 };
  const target = { x: 0, y: 40 };
  const route = routeWire(source, target, obstacles, { sourceId: 'c', targetId: 'a' });
  assertValidWire(route, source, target, obstacles);
});

test('routeWire wraps cleanly around a node for a self-loop', () => {
  const obstacles: ObstacleBox[] = [{ id: 'a', x: 100, y: 100, width: 260, height: 80 }];
  const source = { x: 360, y: 140 };
  const target = { x: 100, y: 140 };
  const route = routeWire(source, target, obstacles, { sourceId: 'a', targetId: 'a' });
  assertValidWire(route, source, target, obstacles);
});

test('routeWire falls back to narrower padding when nodes are packed closely together', () => {
  const obstacles: ObstacleBox[] = [
    { id: 'a', x: 0, y: 0, width: 260, height: 80 },
    { id: 'blocker', x: 280, y: 0, width: 100, height: 80 }, // only 20px gap to the right of a
    { id: 'c', x: 450, y: 0, width: 100, height: 80 },
  ];
  const source = { x: 260, y: 40 };
  const target = { x: 450, y: 40 };
  const route = routeWire(source, target, obstacles, { sourceId: 'a', targetId: 'c' });
  assertValidWire(route, source, target, obstacles);
});
