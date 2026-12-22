import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Edge, Node } from '@xyflow/react';
import { SYSTEM_KINDS } from '../../engine/registry';
import { arrange } from '../graph/arrange';
import { NOTE_HANDLE, canConnect, inputHandleIds, isOccupiedSingle, nextInputHandle, replaceInput } from './calc';

function node(id: string, type: string, x = 0, y = 0, data: Record<string, unknown> = {}): Node {
  return { id, type, position: { x, y }, data } as Node;
}

test('a note connects to any non-note node without occupying single or variadic data inputs', () => {
  const nodes: Node[] = [
    node('note1', 'note', 500, 0, { text: '提示 A' }),
    node('note2', 'note', 500, 100, { text: '提示 B' }),
    node('num', 'calcNumber', 100, 0),
    node('delay', 'calcDelay', 300, 0),
    node('exec', 'calcExec', 600, 0),
    node('cluster1', 'cluster', 800, 0, { graph: { nodes: [], edges: [] } }),
  ];
  const noteEdge: Edge = {
    id: 'e-note-delay',
    source: 'note1',
    sourceHandle: NOTE_HANDLE,
    target: 'delay',
    targetHandle: NOTE_HANDLE,
  };
  const noteExecEdge: Edge = {
    id: 'e-note-exec',
    source: 'note1',
    sourceHandle: NOTE_HANDLE,
    target: 'exec',
    targetHandle: NOTE_HANDLE,
  };
  const edges: Edge[] = [noteEdge, noteExecEdge];

  // A note can annotate source-only nodes, clusters, and nodes that already have another note.
  assert.equal(canConnect(SYSTEM_KINDS, nodes, edges, { source: 'note1', target: 'num' }), true);
  assert.equal(canConnect(SYSTEM_KINDS, nodes, edges, { source: 'note1', target: 'cluster1' }), true);
  assert.equal(canConnect(SYSTEM_KINDS, nodes, edges, { source: 'note2', target: 'delay' }), true);
  // Duplicate note -> target and any connection into a note are rejected.
  assert.equal(canConnect(SYSTEM_KINDS, nodes, edges, { source: 'note1', target: 'delay' }), false);
  assert.equal(canConnect(SYSTEM_KINDS, nodes, edges, { source: 'num', target: 'note1' }), false);

  // Single-input `delay` is NOT considered occupied by its attached note, and replacing its data input keeps the note.
  assert.equal(isOccupiedSingle(SYSTEM_KINDS, nodes, edges, 'delay'), false);
  assert.equal(canConnect(SYSTEM_KINDS, nodes, edges, { source: 'num', target: 'delay', targetHandle: 'in' }), true);

  const withData: Edge[] = [...edges, { id: 'e-num-delay', source: 'num', target: 'delay', targetHandle: 'in' }];
  assert.equal(isOccupiedSingle(SYSTEM_KINDS, nodes, withData, 'delay'), true);
  const replaced = replaceInput(withData, 'exec', 'delay', 'in', nodes);
  assert.equal(replaced.some((e) => e.id === 'e-note-delay'), true, 'note link survives single-input replacement');
  assert.equal(replaced.some((e) => e.source === 'exec' && e.target === 'delay'), true);

  // Variadic `exec` ignores note links when computing input handle slots.
  assert.deepEqual(inputHandleIds(SYSTEM_KINDS, 'calcExec', 'exec', edges), ['in-0']);
  assert.equal(nextInputHandle(SYSTEM_KINDS, 'calcExec', 'exec', edges), 'in-0');
});

test('arrange ignores dashed note links and puts notes and orphan nodes in the leftmost column', () => {
  const nodes: Node[] = [
    node('num', 'calcNumber', 200, 0),
    node('delay', 'calcDelay', 500, 0),
    node('note1', 'note', 700, 40, { text: '连到延迟节点的注释' }),
    node('test1', 'calcTestInput', 600, 160, { port: 'entry' }),
  ];
  const edges: Edge[] = [
    { id: 'e1', source: 'num', target: 'delay', targetHandle: 'in' },
    { id: 'e2', source: 'note1', sourceHandle: NOTE_HANDLE, target: 'delay', targetHandle: NOTE_HANDLE },
  ];
  const arranged = arrange(nodes, edges);
  const at = new Map(arranged.map((n) => [n.id, n.position] as const));
  assert.equal(at.get('note1')!.x, 200);
  assert.equal(at.get('test1')!.x, 200);
  assert.ok(at.get('note1')!.x < at.get('num')!.x);
  assert.ok(at.get('num')!.x < at.get('delay')!.x);
});
