import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeWire, wirePath, type Box } from './route';

type P = { x: number; y: number };

function octilinear(a: P, b: P): boolean {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  return dx < 1e-6 || dy < 1e-6 || Math.abs(dx - dy) < 1e-6;
}

function insideBox(p: P, box: Box): boolean {
  return p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height;
}

function samples(points: readonly P[]): P[] {
  const out: P[] = [];
  for (let k = 0; k < points.length - 1; k++) {
    const a = points[k];
    const b = points[k + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
    for (let s = 0; s <= steps; s++) {
      out.push({ x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps });
    }
  }
  return out;
}

test('a run with nothing in the way is one straight segment', () => {
  const route = routeWire({ x: 0, y: 50 }, { x: 300, y: 50 }, []);
  assert.deepEqual(route, [
    { x: 0, y: 50 },
    { x: 300, y: 50 },
  ]);
});

test('every segment is at 0, 45 or 90 degrees, and both ends are entered sideways', () => {
  const source: Box = { x: -100, y: 20, width: 100, height: 60 };
  const target: Box = { x: 400, y: 120, width: 100, height: 60 };
  const obstacle: Box = { x: 150, y: -40, width: 60, height: 100 };
  const route = routeWire({ x: 0, y: 50 }, { x: 400, y: 150 }, [source, target, obstacle]);

  for (let k = 0; k < route.length - 1; k++) {
    assert.ok(octilinear(route[k], route[k + 1]), `segment ${k} is not at 0, 45 or 90 degrees`);
  }
  assert.deepEqual(route[0], { x: 0, y: 50 });
  assert.deepEqual(route.at(-1), { x: 400, y: 150 });
  assert.equal(route[0].y, route[1].y, 'the wire leaves the source horizontally');
  assert.equal(route.at(-2)?.y, route.at(-1)?.y, 'the wire enters the target horizontally');
});

test('the route goes around a node that is in the way', () => {
  const source: Box = { x: -100, y: 20, width: 100, height: 60 };
  const target: Box = { x: 300, y: 20, width: 100, height: 60 };
  const obstacle: Box = { x: 150, y: -100, width: 60, height: 200 };
  const route = routeWire({ x: 0, y: 50 }, { x: 300, y: 50 }, [source, target, obstacle]);

  assert.ok(route.length > 2, 'the route is not a straight line through the obstacle');
  for (const p of samples(route)) {
    for (const box of [source, target, obstacle]) {
      assert.equal(insideBox(p, box), false, `point (${p.x}, ${p.y}) is inside a node`);
    }
  }
});

test('wirePath rounds each corner of the route', () => {
  assert.equal(wirePath([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }]), 'M 0 0 L 32 0 Q 40 0 40 8 L 40 40');
  assert.equal(wirePath([]), '');
});
