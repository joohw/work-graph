import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allKinds } from '../../examples/kinds';
import { collectModules, dirtyBetween, type GraphTree } from '../dirty';
import type { EdgeRecord, GraphRecord, NodeRecord } from '../types';

const kinds = allKinds();

function node(id: string, type: string, data: Record<string, unknown> = {}, pos = { x: 0, y: 0 }): NodeRecord {
  return { id, type, position: pos, data };
}

function wire(id: string, source: string, target: string, targetHandle?: string | null, sourceHandle?: string | null): EdgeRecord {
  return { id, source, target, sourceHandle: sourceHandle ?? null, targetHandle: targetHandle ?? null };
}

test('editing a node invalidates only that node and its downstream successors', () => {
  const base: GraphTree = {
    graph: {
      nodes: [
        node('a', 'calcNumber', { label: 'A', value: 2, initial: 2 }),
        node('b', 'calcExec', { code: 'return inputs[0] * 10;' }),
        node('c', 'calcFormat', { precision: 1 }),
        node('side', 'calcFormat', { precision: 0 }),
      ],
      edges: [wire('e1', 'a', 'b', 'in-0'), wire('e2', 'b', 'c', 'in'), wire('e3', 'a', 'side', 'in')],
    },
  };
  const next: GraphTree = {
    graph: {
      ...base.graph,
      nodes: base.graph.nodes.map((n) => (n.id === 'b' ? node('b', 'calcExec', { code: 'return inputs[0] * 20;' }) : n)),
    },
  };
  const dirty = dirtyBetween(base, next, kinds, 'play');
  assert.deepEqual([...dirty.nodes].sort(), ['b', 'c']);
  assert.equal(dirty.nodes.has('a'), false);
  assert.equal(dirty.nodes.has('side'), false);
});

test('adding or removing an edge invalidates only the target node and its downstream', () => {
  const base: GraphTree = {
    graph: {
      nodes: [
        node('a', 'calcNumber', { value: 3 }),
        node('b', 'calcNumber', { value: 4 }),
        node('add', 'calcAdd'),
        node('fmt', 'calcFormat'),
      ],
      edges: [wire('e1', 'a', 'add', 'in-0'), wire('e2', 'add', 'fmt', 'in')],
    },
  };
  const withSecondWire: GraphTree = {
    graph: {
      nodes: base.graph.nodes,
      edges: [...base.graph.edges, wire('e3', 'b', 'add', 'in-1')],
    },
  };
  const dirtyAdded = dirtyBetween(base, withSecondWire, kinds, 'play');
  assert.deepEqual([...dirtyAdded.nodes].sort(), ['add', 'fmt']);

  const withoutWire: GraphTree = {
    graph: {
      nodes: base.graph.nodes,
      edges: [wire('e1', 'a', 'add', 'in-0')],
    },
  };
  const dirtyRemoved = dirtyBetween(base, withoutWire, kinds, 'play');
  assert.deepEqual([...dirtyRemoved.nodes], ['fmt']);
});

test('non-compute edits produce zero dirty nodes', () => {
  const base: GraphTree = {
    graph: {
      nodes: [
        node('n', 'calcNumber', { label: '数字', value: 5, initial: 1 }, { x: 0, y: 0 }),
        node('t', 'calcText', { label: '文本', value: 'hi', initial: '' }, { x: 10, y: 20 }),
        node('p', 'preview', { label: '预览', format: 'markdown' }, { x: 30, y: 40 }),
        node('ti', 'calcTestInput', { value: 1, port: 'in1' }),
      ],
      edges: [wire('e1', 't', 'p', null, null)],
    },
  };
  const next: GraphTree = {
    graph: {
      nodes: [
        node('n', 'calcNumber', { label: '改名数字', value: 5, initial: 99, note: '数字注释' }, { x: 300, y: 400 }),
        node('t', 'calcText', { label: '改名文本', value: 'hi', initial: 'default' }, { x: 500, y: 600 }),
        node('p', 'preview', { label: '改名预览', format: 'html', note: '预览注释' }, { x: 700, y: 800 }),
        node('ti', 'calcTestInput', { value: 42, port: 'other' }),
      ],
      // Equivalent handles ('in' / 'out' vs null) and new edge ids do not dirty the target.
      edges: [wire('e-renamed', 't', 'p', 'in', 'out')],
    },
  };
  const dirty = dirtyBetween(base, next, kinds, 'play');
  assert.deepEqual([...dirty.nodes], []);
  assert.deepEqual([...dirty.ports], []);
});

test('dirty propagation penetrates cluster ports without invalidating clean sibling branches inside or outside', () => {
  const makeCluster = (scoreCode: string): GraphRecord => ({
    nodes: [
      node('inFast', 'boundaryIn', { label: 'fast', type: 'number' }),
      node('inExpected', 'boundaryIn', { label: 'expected', type: 'number' }),
      node('heavy', 'calcExec', { code: 'return inputs[0] * 2;' }),
      node('score', 'calcExec', { code: scoreCode }),
      node('outHeavy', 'boundaryOut', { type: 'number' }),
      node('outScore', 'boundaryOut', { type: 'number' }),
    ],
    edges: [
      wire('ie1', 'inFast', 'heavy', 'in-0'),
      wire('ie2', 'heavy', 'outHeavy', 'in'),
      wire('ie3', 'heavy', 'score', 'in-0'),
      wire('ie4', 'inExpected', 'score', 'in-1'),
      wire('ie5', 'score', 'outScore', 'in'),
    ],
  });

  const base: GraphTree = {
    graph: {
      nodes: [
        node('fastSrc', 'calcNumber', { value: 10 }),
        node('expSrc', 'calcNumber', { value: 20 }),
        node('c1', 'cluster', { label: 'Bench', graph: makeCluster('return inputs[0] - inputs[1];') }),
        node('afterHeavy', 'calcFormat'),
        node('afterScore', 'calcFormat'),
      ],
      edges: [
        wire('e1', 'fastSrc', 'c1', 'in-inFast'),
        wire('e2', 'expSrc', 'c1', 'in-inExpected'),
        wire('e3', 'c1', 'afterHeavy', 'in', 'out-outHeavy'),
        wire('e4', 'c1', 'afterScore', 'in', 'out-outScore'),
      ],
    },
  };

  // Changing expSrc outside only dirties c1/inExpected -> c1/score -> c1/outScore -> afterScore, keeping c1/heavy and afterHeavy clean.
  const changedExp: GraphTree = {
    graph: {
      ...base.graph,
      nodes: base.graph.nodes.map((n) => (n.id === 'expSrc' ? node('expSrc', 'calcNumber', { value: 25 }) : n)),
    },
  };
  const dirtyFromExp = dirtyBetween(base, changedExp, kinds, 'play');
  assert.deepEqual(
    [...dirtyFromExp.nodes].sort(),
    ['afterScore', 'c1', 'c1/inExpected', 'c1/outScore', 'c1/score', 'expSrc'],
  );
  assert.equal(dirtyFromExp.nodes.has('c1/heavy'), false);
  assert.equal(dirtyFromExp.nodes.has('afterHeavy'), false);
  assert.deepEqual([...dirtyFromExp.ports].sort(), ['afterScore:out', 'c1/inExpected:out', 'c1/score:out', 'c1:outScore', 'expSrc:out']);

  // Editing score inside the cluster leaves c1/heavy and afterHeavy clean as well.
  const changedInner: GraphTree = {
    graph: {
      ...base.graph,
      nodes: base.graph.nodes.map((n) =>
        n.id === 'c1' ? node('c1', 'cluster', { label: 'Renamed', graph: makeCluster('return inputs[0] + inputs[1];') }) : n,
      ),
    },
  };
  const dirtyFromInner = dirtyBetween(base, changedInner, kinds, 'play');
  assert.deepEqual([...dirtyFromInner.nodes].sort(), ['afterScore', 'c1', 'c1/outScore', 'c1/score']);
  assert.equal(dirtyFromInner.nodes.has('c1/heavy'), false);
  assert.equal(dirtyFromInner.nodes.has('afterHeavy'), false);
});

test('editing a shared subgraph module fans out only to the affected inner and downstream nodes of each instance', () => {
  const makeSub = (scoreCode: string): GraphRecord => ({
    nodes: [
      node('model', 'boundaryIn', { type: 'text' }),
      node('expected', 'boundaryIn', { type: 'text' }),
      node('call', 'httpRequest', { method: 'POST', url: 'http://127.0.0.1:8788' }),
      node('score', 'calcExec', { code: scoreCode }),
      node('answerOut', 'boundaryOut', { type: 'text' }),
      node('scoreOut', 'boundaryOut', { type: 'number' }),
    ],
    edges: [
      wire('se1', 'model', 'call', 'in-0'),
      wire('se2', 'call', 'answerOut', 'in'),
      wire('se3', 'call', 'score', 'in-0'),
      wire('se4', 'expected', 'score', 'in-1'),
      wire('se5', 'score', 'scoreOut', 'in'),
    ],
  });

  const main: GraphRecord = {
    nodes: [
      node('exp', 'calcText', { value: '391' }),
      node('m1', 'calcText', { value: 'fast' }),
      node('m2', 'calcText', { value: 'reasoning' }),
      node('b1', 'graphRef', { path: 'sub.wg.json' }),
      node('b2', 'graphRef', { path: 'sub.wg.json' }),
      node('ansPreview', 'preview', { format: 'text' }),
      node('board', 'calcAdd'),
    ],
    edges: [
      wire('e1', 'm1', 'b1', 'in-model'),
      wire('e2', 'exp', 'b1', 'in-expected'),
      wire('e3', 'm2', 'b2', 'in-model'),
      wire('e4', 'exp', 'b2', 'in-expected'),
      wire('e5', 'b1', 'ansPreview', 'in', 'out-answerOut'),
      wire('e6', 'b1', 'board', 'in-0', 'out-scoreOut'),
      wire('e7', 'b2', 'board', 'in-1', 'out-scoreOut'),
    ],
  };

  const base: GraphTree = { graph: main, modules: { 'sub.wg.json': makeSub('return 100;') } };
  const nextSubEdited: GraphTree = { graph: main, modules: { 'sub.wg.json': makeSub('return 85;') } };
  const dirtySub = dirtyBetween(base, nextSubEdited, kinds, 'play');
  assert.deepEqual(
    [...dirtySub.nodes].sort(),
    ['b1', 'b1/outScore' in dirtySub.nodes ? '' : 'b1/score', 'b1/scoreOut', 'b2', 'b2/score', 'b2/scoreOut', 'board'].filter(Boolean).sort(),
  );
  assert.equal(dirtySub.nodes.has('b1/call'), false);
  assert.equal(dirtySub.nodes.has('b2/call'), false);
  assert.equal(dirtySub.nodes.has('ansPreview'), false);

  // Changing only m2 in main leaves b1 completely untouched.
  const nextOneInstance: GraphTree = {
    graph: {
      ...main,
      nodes: main.nodes.map((n) => (n.id === 'm2' ? node('m2', 'calcText', { value: 'other-model' }) : n)),
    },
    modules: base.modules,
  };
  const dirtyOne = dirtyBetween(base, nextOneInstance, kinds, 'play');
  assert.equal(dirtyOne.nodes.has('b1'), false);
  assert.equal(dirtyOne.nodes.has('b1/call'), false);
  assert.equal(dirtyOne.nodes.has('b2'), true);
  assert.equal(dirtyOne.nodes.has('b2/call'), true);
  assert.equal(dirtyOne.nodes.has('board'), true);
});

test('collectModules gathers nested modules once and records unreadable ones without throwing', () => {
  const top: GraphRecord = {
    nodes: [
      node('r1', 'graphRef', { path: 'a.wg.json' }),
      node('r2', 'graphRef', { path: 'a.wg.json' }),
      node('c1', 'cluster', { graph: { nodes: [node('r3', 'graphRef', { path: 'missing.wg.json' })], edges: [] } }),
    ],
    edges: [],
  };
  const modA: GraphRecord = {
    nodes: [node('nested', 'graphRef', { path: 'b.wg.json' }), node('cycle', 'graphRef', { path: 'a.wg.json' })],
    edges: [],
  };
  const modB: GraphRecord = { nodes: [node('n', 'calcNumber', { value: 1 })], edges: [] };
  let reads = 0;
  const snap = collectModules(top, (p) => {
    reads += 1;
    if (p === 'a.wg.json') return modA;
    if (p === 'b.wg.json') return modB;
    throw new Error(`missing ${p}`);
  });
  assert.equal(reads, 3);
  assert.deepEqual(Object.keys(snap.modules).sort(), ['a.wg.json', 'b.wg.json']);
  assert.match(snap.errors['missing.wg.json'] ?? '', /missing/);
});

test('editing built-in data.note on a node does not invalidate cached results', () => {
  const base: GraphTree = {
    graph: {
      nodes: [node('e1', 'calcExec', { code: 'return 1;' }), node('d1', 'calcDelay', { ms: 100 })],
      edges: [wire('w1', 'e1', 'd1', 'in')],
    },
  };
  const annotated: GraphTree = {
    graph: {
      nodes: [
        node('e1', 'calcExec', { code: 'return 1;', note: '内置注释内容' }),
        node('d1', 'calcDelay', { ms: 100, note: '延迟注释' }),
      ],
      edges: [wire('w1', 'e1', 'd1', 'in')],
    },
  };
  const dirty = dirtyBetween(base, annotated, kinds, 'play');
  assert.deepEqual([...dirty.nodes], []);
  assert.deepEqual([...dirty.ports], []);
});
