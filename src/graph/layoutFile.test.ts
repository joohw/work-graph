import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Node } from '@xyflow/react';
import { applyLayout, readLayout, serializeLayout } from './layoutFile';
import { FORMAT_NAME, FORMAT_VERSION, readDocument, serializeDocument, type GraphDocument } from './store';

function node(id: string, x: number, y: number, data: Record<string, unknown> = {}): Node {
  return { id, type: 'calcNumber', position: { x, y }, data } as Node;
}

function docOf(nodes: Node[]): GraphDocument {
  return { format: FORMAT_NAME, version: FORMAT_VERSION, nodes, edges: [] };
}

test('moving nodes leaves the graph file unchanged, and only the layout differs', () => {
  const doc = docOf([node('a', 0, 0), node('b', 200, 0)]);
  const moved = docOf(doc.nodes.map((n) => ({ ...n, position: { x: n.position.x + 50, y: 9 } })));
  assert.equal(JSON.stringify(serializeDocument(moved)), JSON.stringify(serializeDocument(doc)));
  assert.doesNotMatch(JSON.stringify(serializeDocument(doc)), /"position"/);
  assert.notEqual(JSON.stringify(serializeLayout(moved)), JSON.stringify(serializeLayout(doc)));
});

test('the layout holds the positions of every level, rounded and sorted by id', () => {
  const inner = docOf([node('x', 3.4, 5.6)]).nodes;
  const cluster = node('c', 100, 0, { graph: { nodes: inner, edges: [] } });
  const layout = serializeLayout(docOf([node('b', 1, 2), cluster]));
  assert.deepEqual(Object.keys(layout.positions), ['b', 'c', 'x']);
  assert.deepEqual(layout.positions, { b: { x: 1, y: 2 }, c: { x: 100, y: 0 }, x: { x: 3, y: 6 } });
});

test('a layout file of another format or version is refused, and a missing one is empty', () => {
  assert.equal(readLayout(null).positions.size, 0);
  assert.equal(readLayout(null).heights.size, 0);
  assert.throws(() => readLayout({ format: 'other', version: 1, positions: {} }), /布局文件/);
  assert.throws(() => readLayout({ format: 'work-graph-layout', version: 2, positions: {} }), /版本/);
  assert.throws(() => readLayout({ format: 'work-graph-layout', version: 1, positions: { a: { x: 'left', y: 0 } } }), /位置无效/);
  assert.throws(() => readLayout({ format: 'work-graph-layout', version: 1, positions: {}, heights: { a: 961 } }), /高度无效/);
});

test('a round trip gives every node back its position', () => {
  const doc = docOf([node('a', 10, 20), node('b', 300, 40)]);
  const loaded = applyLayout(readDocument(serializeDocument(doc)), readLayout(serializeLayout(doc)));
  assert.deepEqual(
    loaded.nodes.map((n) => [n.id, n.position]),
    [
      ['a', { x: 10, y: 20 }],
      ['b', { x: 300, y: 40 }],
    ],
  );
});

test('a node the layout does not name is placed to the right of the named ones, not on top of them', () => {
  const bare = (id: string) => ({ id, type: 'calcNumber', data: {} }) as unknown as Node;
  const layout = readLayout({
    format: 'work-graph-layout',
    version: 1,
    positions: { a: { x: 0, y: 0 }, b: { x: 100, y: 50 } },
  });
  const loaded = applyLayout(docOf([bare('a'), bare('b'), bare('u1'), bare('u2')]), layout);
  const at = (id: string) => loaded.nodes.find((n) => n.id === id)!.position;
  assert.deepEqual(at('a'), { x: 0, y: 0 });
  assert.deepEqual(at('b'), { x: 100, y: 50 });
  assert.ok(at('u1').x >= 100 + 320, 'unplaced nodes start right of the placed ones');
  assert.notDeepEqual(at('u1'), at('u2'));
});

test('height overrides live in the layout file, round-trip, and stay out of the graph document', () => {
  const doc = docOf([{ ...node('a', 10, 20), heightOverride: 240 } as Node & { heightOverride: number }]);
  assert.doesNotMatch(JSON.stringify(serializeDocument(doc)), /heightOverride/);
  const layout = serializeLayout(doc);
  assert.deepEqual(layout.heights, { a: 240 });
  const loaded = applyLayout(
    readDocument(JSON.parse(JSON.stringify(serializeDocument(doc)))),
    readLayout(JSON.parse(JSON.stringify(layout))),
  );
  assert.equal((loaded.nodes[0] as Node & { heightOverride?: number }).heightOverride, 240);
  assert.doesNotMatch(JSON.stringify(serializeLayout(docOf([node('a', 10, 20)]))), /heights/);
});
