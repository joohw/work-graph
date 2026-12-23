import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Edge, Node } from '@xyflow/react';
import { SYSTEM_KINDS } from '../../engine/registry';
import { arrange } from '../graph/arrange';
import { canConnect, inputHandleIds, isOccupiedSingle, nextInputHandle, replaceInput } from './calc';

function node(id: string, type: string, x = 0, y = 0, data: Record<string, unknown> = {}): Node {
  return { id, type, position: { x, y }, data } as Node;
}

test('single and variadic input connection helpers handle occupancy and slot allocation', () => {
  const nodes: Node[] = [
    node('num', 'calcNumber', 100, 0, { note: '输入数字' }),
    node('delay', 'calcDelay', 300, 0),
    node('exec', 'calcExec', 600, 0),
  ];
  const emptyEdges: Edge[] = [];

  assert.equal(isOccupiedSingle(SYSTEM_KINDS, nodes, emptyEdges, 'delay'), false);
  assert.equal(canConnect(SYSTEM_KINDS, nodes, emptyEdges, { source: 'num', target: 'delay', targetHandle: 'in' }), true);

  const withData: Edge[] = [{ id: 'e-num-delay', source: 'num', target: 'delay', targetHandle: 'in' }];
  assert.equal(isOccupiedSingle(SYSTEM_KINDS, nodes, withData, 'delay'), true);
  assert.equal(canConnect(SYSTEM_KINDS, nodes, withData, { source: 'exec', target: 'delay', targetHandle: 'in' }), false);

  const replaced = replaceInput(withData, 'exec', 'delay', 'in');
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].source, 'exec');
  assert.equal(replaced[0].target, 'delay');

  assert.deepEqual(inputHandleIds(SYSTEM_KINDS, 'calcExec', 'exec', emptyEdges), ['in-0']);
  assert.equal(nextInputHandle(SYSTEM_KINDS, 'calcExec', 'exec', emptyEdges), 'in-0');
});

test('arrange puts orphan nodes in the leftmost column before wired flows', () => {
  const nodes: Node[] = [
    node('num', 'calcNumber', 200, 0),
    node('delay', 'calcDelay', 500, 0),
    node('test1', 'calcTestInput', 600, 160, { port: 'entry' }),
  ];
  const edges: Edge[] = [{ id: 'e1', source: 'num', target: 'delay', targetHandle: 'in' }];
  const arranged = arrange(nodes, edges);
  const at = new Map(arranged.map((n) => [n.id, n.position] as const));
  assert.equal(at.get('test1')!.x, 200);
  assert.ok(at.get('test1')!.x < at.get('num')!.x);
  assert.ok(at.get('num')!.x < at.get('delay')!.x);
});
