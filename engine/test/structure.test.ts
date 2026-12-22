import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextFor, runGraph, type EdgeRecord, type GraphRecord, type Host, type NodeRecord } from '../index';
import { groupNodes, ungroupNode } from '../structure';
import { Fault } from '../types';

const host: Host = {
  readModule: (file) => {
    throw new Error(`no module ${file}`);
  },
  kinds: allKinds(),
  readWeights: (file) => {
    throw new Error(`no weights ${file}`);
  },
};

function node(id: string, type: string, data: Record<string, unknown>, x: number, y: number): NodeRecord {
  return { id, type, position: { x, y }, data };
}

function wire(id: string, source: string, target: string, sourceHandle: string | null, targetHandle: string | null): EdgeRecord {
  return { id, source, target, sourceHandle, targetHandle };
}

// n1 + n2 -> s1 -> s2 -> t
const chain: GraphRecord = {
  nodes: [
    node('n1', 'calcNumber', { value: 2 }, 0, 0),
    node('n2', 'calcNumber', { value: 3 }, 0, 100),
    node('s1', 'calcAdd', {}, 200, 50),
    node('s2', 'calcAdd', {}, 400, 50),
    node('t', 'calcFormat', { precision: 1, grouping: false }, 600, 50),
  ],
  edges: [
    wire('e1', 'n1', 's1', null, 'in-0'),
    wire('e2', 'n2', 's1', null, 'in-1'),
    wire('e3', 's1', 's2', null, 'in-0'),
    wire('e4', 's2', 't', null, 'in'),
  ],
};

function wireKeys(edges: EdgeRecord[]): string[] {
  return edges.map((e) => `${e.source}:${e.sourceHandle ?? ''}>${e.target}:${e.targetHandle ?? ''}`).sort();
}

test('grouping moves the inside and rewires the wires that cross the boundary', () => {
  const grouped = groupNodes(chain, ['s1', 's2'], { clusterId: 'c1', label: 'Cluster' });
  assert.ok(!(grouped instanceof Fault));
  const cluster = grouped.nodes.find((n) => n.id === 'c1');
  assert.equal(cluster?.type, 'cluster');
  assert.deepEqual(grouped.nodes.map((n) => n.id).sort(), ['c1', 'n1', 'n2', 't']);

  const outer = grouped.edges.find((e) => e.id === 'e1');
  assert.equal(outer?.target, 'c1');
  assert.equal(outer?.targetHandle, 'in-c1-in-e1');
  const out = grouped.edges.find((e) => e.id === 'e4');
  assert.equal(out?.source, 'c1');
  assert.equal(out?.sourceHandle, 'out-c1-out-e4');

  const inner = (cluster?.data as { graph: GraphRecord }).graph;
  assert.deepEqual(inner.nodes.map((n) => n.id).sort(), ['c1-in-e1', 'c1-in-e2', 'c1-out-e4', 's1', 's2']);
  assert.equal(inner.edges.length, 4);
});

test('a grouped graph runs to the same values inside the cluster', async () => {
  const grouped = groupNodes(chain, ['s1', 's2'], { clusterId: 'c1', label: 'Cluster' });
  assert.ok(!(grouped instanceof Fault));
  const report = await runGraph(grouped as GraphRecord, contextFor(host), { mode: 'play' });
  assert.equal(report.nodes.c1?.state, 'done');
  assert.equal(report.nodes['c1/s2']?.value, 5);
  assert.equal(report.nodes.t?.value, '5.0');
});

test('ungrouping restores the same wires', () => {
  const grouped = groupNodes(chain, ['s1', 's2'], { clusterId: 'c1', label: 'Cluster' });
  assert.ok(!(grouped instanceof Fault));
  const restored = ungroupNode(grouped, 'c1');
  assert.ok(!(restored instanceof Fault));
  assert.deepEqual(restored.nodes.map((n) => n.id).sort(), chain.nodes.map((n) => n.id).sort());
  assert.deepEqual(wireKeys(restored.edges), wireKeys(chain.edges));
});

test('a selection with a boundary node or a cluster is refused', () => {
  const withBoundary = {
    nodes: [...chain.nodes, node('in', 'boundaryIn', { type: 'any' }, 0, 200)],
    edges: chain.edges,
  };
  const refused = groupNodes(withBoundary, ['s1', 'in'], { clusterId: 'c1', label: 'Cluster' });
  assert.ok(refused instanceof Fault);
  assert.equal(refused.code, 'block.nested');
});

test('a selection of fewer than two nodes is refused', () => {
  const refused = groupNodes(chain, ['s1'], { clusterId: 'c1', label: 'Cluster' });
  assert.ok(refused instanceof Fault);
  assert.equal(refused.code, 'block.too_small');
});

test('ungrouping something that is not a cluster is refused', () => {
  const refused = ungroupNode(chain, 's1');
  assert.ok(refused instanceof Fault);
  assert.equal(refused.code, 'node.not_found');
});


test('note links do not create cluster boundary ports and do not block ungrouping an annotated cluster', () => {
  const withNotes: GraphRecord = {
    nodes: [
      ...chain.nodes,
      node('noteOuter', 'note', { text: '外部注释' }, -100, 0),
      node('noteInner', 'note', { text: '内部注释' }, 200, -50),
    ],
    edges: [
      ...chain.edges,
      wire('en1', 'noteOuter', 's1', 'note', 'note'),
      wire('en2', 'noteInner', 's2', 'note', 'note'),
    ],
  };
  const grouped = groupNodes(withNotes, ['s1', 's2', 'noteInner'], { clusterId: 'c1', label: 'Cluster' });
  assert.ok(!(grouped instanceof Fault));
  const cluster = grouped.nodes.find((n) => n.id === 'c1');
  const inner = (cluster?.data as { graph: GraphRecord }).graph;
  assert.equal(inner.edges.some((e) => e.id === 'en2'), true, 'inner note link stays inside the cluster');
  assert.equal(
    inner.nodes.some((n) => n.id.includes('en1')),
    false,
    'crossing note link does not create a boundary port',
  );

  const annotatedCluster: GraphRecord = {
    nodes: grouped.nodes,
    edges: [...grouped.edges, wire('en3', 'noteOuter', 'c1', 'note', 'note')],
  };
  const restored = ungroupNode(annotatedCluster, 'c1');
  assert.ok(!(restored instanceof Fault));
  assert.equal(restored.edges.some((e) => e.id === 'en2'), true);
});
