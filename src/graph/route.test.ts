import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeWire, wirePath } from './route';

type P = { x: number; y: number };

function octilinear(a: P, b: P): boolean {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  return dx < 1e-6 || dy < 1e-6 || Math.abs(dx - dy) < 1e-6;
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
