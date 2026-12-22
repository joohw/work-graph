import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Edge, Node } from '@xyflow/react';
import { docAt, groupDocument, localKeys, localRecord, nodePaths, ungroupDocument, validScope, writeAt } from './cluster';
import { FORMAT_NAME, FORMAT_VERSION, type GraphDocument } from './store';

function node(id: string, type: string, x: number, y: number, data: Record<string, unknown> = {}): Node {
  return { id, type, position: { x, y }, data };
}

function edge(id: string, source: string, target: string, sourceHandle: string | null, targetHandle: string | null): Edge {
  return { id, source, target, sourceHandle, targetHandle };
}

// The top graph has one cluster c1 holding s1 and s2. Its inside is a graph of the same shape.
const doc: GraphDocument = {
  format: FORMAT_NAME,
  version: FORMAT_VERSION,
  nodes: [
    node('n1', 'calcNumber', 0, 0, { value: 2 }),
    node('c1', 'cluster', 200, 0, {
      label: 'Sum',
      graph: {
        nodes: [node('in', 'boundaryIn', 0, 0, { type: 'any' }), node('s1', 'calcAdd', 100, 0), node('s2', 'calcAdd', 200, 0)],
        edges: [edge('w1', 'in', 's1', null, 'in-0'), edge('w2', 's1', 's2', null, 'in-0')],
      },
    }),
  ],
  edges: [edge('e1', 'n1', 'c1', null, 'in-in')],
};

test('the open graph is the inside of the scope, and writing it back keeps the rest', () => {
  const open = docAt(doc, ['c1']);
  assert.deepEqual(open.nodes.map((n) => n.id), ['in', 's1', 's2']);
  assert.deepEqual(open.edges.map((e) => e.id), ['w1', 'w2']);

  const edited: GraphDocument = { ...open, nodes: open.nodes.filter((n) => n.id !== 's2'), edges: [] };
  const written = writeAt(doc, ['c1'], edited);
  assert.deepEqual(written.nodes.map((n) => n.id), ['n1', 'c1']);
  assert.deepEqual(written.edges.map((e) => e.id), ['e1']);
  assert.deepEqual(docAt(written, ['c1']).nodes.map((n) => n.id), ['in', 's1']);
  assert.equal(written.nodes[0], doc.nodes[0]);
});

test('the top graph is the document itself when no cluster is open', () => {
  assert.deepEqual(docAt(doc, []).nodes.map((n) => n.id), ['n1', 'c1']);
  assert.deepEqual(writeAt(doc, [], doc), doc);
});

test('a scope that names a removed cluster keeps only its valid prefix', () => {
  assert.deepEqual(validScope(doc, ['c1']), ['c1']);
  assert.deepEqual(validScope(doc, ['c1', 'gone']), ['c1']);
  assert.deepEqual(validScope(doc, ['gone', 'c1']), []);
});

test('results of nested nodes belong to the scope that contains them', () => {
  const keys = ['n1', 'c1', 'c1/s1', 'c1/s2', 'c1/s1:out', 'c1:out-x', 'c1/in:out'];
  assert.deepEqual(localKeys(keys, []), ['n1', 'c1', 'c1:out-x']);
  assert.deepEqual(localKeys(keys, ['c1']), ['s1', 's2', 's1:out', 'in:out']);
  assert.deepEqual(localRecord({ 'c1/s1': 1, 'c1/s1:out': 2, 'c1/s2': 3 }, ['c1']), { s1: 1, 's1:out': 2, s2: 3 });
});

test('every node is listed with its path, including nodes inside clusters', () => {
  assert.deepEqual(nodePaths(doc).map((p) => p.key), ['n1', 'c1', 'c1/in', 'c1/s1', 'c1/s2']);
});

test('grouping and then ungrouping the document keeps its wires', () => {
  const flat: GraphDocument = {
    format: FORMAT_NAME,
    version: FORMAT_VERSION,
    nodes: [node('a', 'calcNumber', 0, 0, { value: 1 }), node('b', 'calcAdd', 200, 0), node('c', 'calcFormat', 400, 0)],
    edges: [edge('e1', 'a', 'b', null, 'in-0'), edge('e2', 'b', 'c', null, 'in')],
  };
  const grouped = groupDocument(flat, ['b'], 'Add');
  assert.equal(grouped.ok, false, 'a single node cannot be grouped');

  const pair: GraphDocument = { ...flat, nodes: [...flat.nodes, node('d', 'calcAdd', 300, 80)] };
  const made = groupDocument(pair, ['b', 'd'], 'Pair');
  assert.ok(made.ok);
  const cluster = made.doc.nodes.find((n) => n.type === 'cluster');
  assert.ok(cluster);
  assert.equal(made.doc.nodes.some((n) => n.id === 'b'), false);

  const back = ungroupDocument(made.doc, cluster.id);
  assert.ok(back.ok);
  assert.deepEqual(back.doc.nodes.map((n) => n.id).sort(), ['a', 'b', 'c', 'd']);
  assert.equal(back.doc.edges.length, 2);
});
