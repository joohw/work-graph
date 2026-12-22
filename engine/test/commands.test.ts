import { allKinds } from '../../examples/kinds';
import { layersOf } from '../graph';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCommand, contextFor, runGraph, type Applied, type Command, type CommandContext, type GraphRecord, type Host } from '../index';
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

const ctx: CommandContext = { host };

function empty(): GraphRecord {
  return { nodes: [], edges: [] };
}

function apply(graph: GraphRecord, command: Command): Applied {
  const out = applyCommand(graph, command, ctx);
  if (out instanceof Fault) throw new Error(`${command.name} refused: ${out.code} ${out.message}`);
  return out;
}

function refusal(graph: GraphRecord, command: Command): string {
  const out = applyCommand(graph, command, ctx);
  assert.ok(out instanceof Fault, `${command.name} should be refused`);
  return out.code;
}

// Adds a node of the given kind at the origin and returns its id with the new graph.
function add(graph: GraphRecord, kind: string, data?: Record<string, unknown>, scope?: string[]) {
  const out = apply(graph, { name: 'node.add', payload: { kind, position: { x: 0, y: 0 }, data, scope } });
  return { id: out.result.id as string, graph: out.graph };
}

function connect(graph: GraphRecord, source: string, target: string, targetHandle: string | null, replace?: boolean): GraphRecord {
  return apply(graph, { name: 'edge.connect', payload: { source, target, targetHandle, replace } }).graph;
}

function innerOf(graph: GraphRecord, clusterId: string): GraphRecord {
  return graph.nodes.find((n) => n.id === clusterId)?.data?.graph as GraphRecord;
}

test('adding a node gives it a fresh id, the kind defaults, and the data given', () => {
  const before = empty();
  const out = apply(before, { name: 'node.add', payload: { kind: 'calcNumber', position: { x: 1, y: 2 }, data: { value: 7 } } });
  const node = out.graph.nodes[0];
  assert.match(node.id, /^calcNumber-/);
  assert.equal(out.result.id, node.id);
  assert.deepEqual(node.data, { label: '数字', value: 7, initial: 1 });
  assert.deepEqual(node.position, { x: 1, y: 2 });
  assert.equal(before.nodes.length, 0, 'the input graph is not changed');
});

test('a kind that is not in the registry is refused', () => {
  assert.equal(refusal(empty(), { name: 'node.add', payload: { kind: 'nope', position: { x: 0, y: 0 } } }), 'node.unknown_kind');
});

test('a cluster is made by grouping, not by adding a node', () => {
  assert.equal(refusal(empty(), { name: 'node.add', payload: { kind: 'cluster', position: { x: 0, y: 0 } } }), 'document.invalid');
});

test('a refused command leaves the graph as it was', () => {
  const one = add(empty(), 'calcNumber');
  const code = refusal(one.graph, {
    name: 'node.move',
    payload: { moves: [{ id: one.id, position: { x: 9, y: 9 } }, { id: 'missing', position: { x: 0, y: 0 } }] },
  });
  assert.equal(code, 'node.not_found');
  assert.deepEqual(one.graph.nodes[0].position, { x: 0, y: 0 });
});

test('setting data merges the patch into the node data', () => {
  const one = add(empty(), 'calcNumber', { value: 1 });
  const out = apply(one.graph, { name: 'node.setData', payload: { id: one.id, patch: { value: 4 } } });
  assert.deepEqual(out.graph.nodes[0].data, { label: '数字', value: 4, initial: 1 });
});

test('removing a node removes the edges that touch it', () => {
  const a = add(empty(), 'calcNumber');
  const b = add(a.graph, 'calcFormat');
  const wired = connect(b.graph, a.id, b.id, 'in');
  const out = apply(wired, { name: 'node.remove', payload: { ids: [a.id] } });
  assert.deepEqual(out.graph.nodes.map((n) => n.id), [b.id]);
  assert.equal(out.graph.edges.length, 0);
});

test('a wire is refused when its input is taken, its types differ, it closes a cycle, or it is a self loop', () => {
  const n1 = add(empty(), 'calcNumber', { value: 2 });
  const n2 = add(n1.graph, 'calcNumber', { value: 3 });
  const m = add(n2.graph, 'calcMatrix');
  const sum = add(m.graph, 'calcAdd');
  const other = add(sum.graph, 'calcAdd');
  const fmt = add(other.graph, 'calcFormat');
  const wired = connect(fmt.graph, n1.id, fmt.id, 'in');
  assert.equal(
    refusal(wired, { name: 'edge.connect', payload: { source: n2.id, target: fmt.id, targetHandle: 'in' } }),
    'port.occupied',
  );
  assert.equal(
    refusal(wired, { name: 'edge.connect', payload: { source: m.id, target: sum.id, targetHandle: 'in-0' } }),
    'port.type_mismatch',
  );
  const linked = connect(wired, sum.id, other.id, 'in-0');
  assert.equal(
    refusal(linked, { name: 'edge.connect', payload: { source: other.id, target: sum.id, targetHandle: 'in-0' } }),
    'edge.cycle',
  );
  assert.equal(
    refusal(linked, { name: 'edge.connect', payload: { source: sum.id, target: sum.id, targetHandle: 'in-0' } }),
    'edge.self',
  );
  assert.equal(
    refusal(linked, { name: 'edge.connect', payload: { source: n1.id, target: 'missing', targetHandle: 'in' } }),
    'node.not_found',
  );
});

test('replace removes the wire in a fixed input before the new one is added', () => {
  const n1 = add(empty(), 'calcNumber', { value: 2 });
  const n2 = add(n1.graph, 'calcNumber', { value: 3 });
  const fmt = add(n2.graph, 'calcFormat');
  const wired = connect(fmt.graph, n1.id, fmt.id, 'in');
  const replaced = connect(wired, n2.id, fmt.id, 'in', true);
  assert.deepEqual(
    replaced.edges.filter((e) => e.target === fmt.id).map((e) => e.source),
    [n2.id],
  );
});

test('a run of commands computes the value the wires describe', async () => {
  const n1 = add(empty(), 'calcNumber', { value: 2 });
  const n2 = add(n1.graph, 'calcNumber', { value: 3 });
  const sum = add(n2.graph, 'calcAdd');
  const fmt = add(sum.graph, 'calcFormat', { precision: 1, grouping: false });
  let graph = connect(fmt.graph, n1.id, sum.id, 'in-0');
  graph = connect(graph, n2.id, sum.id, 'in-1');
  graph = connect(graph, sum.id, fmt.id, 'in');
  const report = await runGraph(graph, contextFor(host), { mode: 'play' });
  assert.equal(report.nodes[fmt.id]?.value, '5.0');
});

test('a scope names the cluster a command acts in, and the top graph is left alone', () => {
  const a = add(empty(), 'calcNumber');
  const b = add(a.graph, 'calcAdd');
  const grouped = apply(b.graph, { name: 'block.group', payload: { ids: [a.id, b.id] } });
  const cluster = grouped.result.id as string;

  const inside = add(grouped.graph, 'calcNumber', {}, [cluster]);
  assert.equal(inside.graph.nodes.some((n) => n.id === inside.id), false);
  assert.equal(innerOf(inside.graph, cluster).nodes.some((n) => n.id === inside.id), true);

  assert.equal(
    refusal(grouped.graph, { name: 'node.add', payload: { kind: 'calcNumber', position: { x: 0, y: 0 }, scope: ['gone'] } }),
    'node.not_found',
  );
});

test('ungrouping by command puts the nodes back in the top graph', () => {
  const a = add(empty(), 'calcNumber');
  const b = add(a.graph, 'calcAdd');
  const grouped = apply(b.graph, { name: 'block.group', payload: { ids: [a.id, b.id], label: 'Pair' } });
  const back = apply(grouped.graph, { name: 'block.ungroup', payload: { id: grouped.result.id as string } });
  assert.deepEqual(back.graph.nodes.map((n) => n.id).sort(), [a.id, b.id].sort());
});

test('pasting a cluster renames everything in it, and its port still reaches its boundary node', () => {
  const src = add(empty(), 'calcNumber', { value: 4 });
  const s1 = add(src.graph, 'calcAdd');
  const fmt = add(s1.graph, 'calcFormat', { precision: 1, grouping: false });
  let graph = connect(fmt.graph, src.id, s1.id, 'in-0');
  graph = apply(graph, { name: 'block.group', payload: { ids: [s1.id, fmt.id] } }).graph;
  const cluster = graph.nodes.find((n) => n.type === 'cluster');
  assert.ok(cluster);
  const feed = graph.edges.find((e) => e.target === cluster.id);
  assert.ok(feed);
  const original = graph.nodes.find((n) => n.id === src.id);
  assert.ok(original);

  const pasted = apply(graph, {
    name: 'node.paste',
    payload: { nodes: [original, cluster], edges: [feed], anchor: { x: 500, y: 500 } },
  });
  const ids = pasted.result.ids as string[];
  assert.equal(ids.length, 2);
  assert.equal(ids.includes(cluster.id), false);

  const copied = pasted.graph.nodes.find((n) => ids.includes(n.id) && n.type === 'cluster');
  assert.ok(copied);
  const oldInner = innerOf(graph, cluster.id).nodes.map((n) => n.id);
  const newInner = innerOf(pasted.graph, copied.id).nodes.map((n) => n.id);
  for (const id of oldInner) assert.equal(newInner.includes(id), false, `${id} was renamed`);

  const boundary = innerOf(pasted.graph, copied.id).nodes.find((n) => n.type === 'boundaryIn');
  assert.ok(boundary);
  const wire = pasted.graph.edges.find((e) => e.target === copied.id);
  assert.equal(wire?.targetHandle, `in-${boundary.id}`);

  const origin = Math.min(original.position!.x, cluster.position!.x);
  assert.equal(copied.position?.x, cluster.position!.x - origin + 500);
});

test('a document of another version is refused, and duplicate ids are refused', () => {
  const version = { format: 'work-graph', version: 2, nodes: [], edges: [] };
  assert.equal(refusal(empty(), { name: 'doc.replace', payload: { document: version } }), 'document.version');
  const dup = {
    format: 'work-graph',
    version: 1,
    nodes: [
      { id: 'a', type: 'calcNumber', position: { x: 0, y: 0 }, data: {} },
      { id: 'a', type: 'calcNumber', position: { x: 0, y: 0 }, data: {} },
    ],
    edges: [],
  };
  assert.equal(refusal(empty(), { name: 'doc.replace', payload: { document: dup } }), 'document.invalid');
  const ok = apply(empty(), { name: 'doc.replace', payload: { document: { ...dup, nodes: [dup.nodes[0]] } } });
  assert.equal(ok.graph.nodes.length, 1);
});

test('a document needs no node positions, but a position that is not a number is refused', () => {
  const bare = { format: 'work-graph', version: 1, nodes: [{ id: 'a', type: 'calcNumber', data: {} }], edges: [] };
  assert.equal(apply(empty(), { name: 'doc.replace', payload: { document: bare } }).graph.nodes.length, 1);
  const bad = { ...bare, nodes: [{ id: 'a', type: 'calcNumber', position: { x: 'left', y: 0 }, data: {} }] };
  assert.equal(refusal(empty(), { name: 'doc.replace', payload: { document: bad } }), 'document.invalid');
});


test('a note connects to any non-note node without occupying data ports or changing execution layers', async () => {
  const note = add(empty(), 'note', { text: '说明' });
  const num = add(note.graph, 'calcNumber', { value: 9 });
  const fmt = add(num.graph, 'calcFormat', { precision: 0, grouping: false });
  let graph = connect(fmt.graph, note.id, num.id, null);
  graph = connect(graph, note.id, fmt.id, null);
  assert.equal(
    refusal(graph, { name: 'edge.connect', payload: { source: note.id, target: fmt.id } }),
    'port.occupied',
  );
  assert.equal(
    refusal(graph, { name: 'edge.connect', payload: { source: num.id, target: note.id } }),
    'port.not_found',
  );
  graph = connect(graph, num.id, fmt.id, 'in');
  const layers = layersOf(graph);
  assert.equal(layers.get(num.id), 0);
  assert.equal(layers.get(fmt.id), 1);
  const report = await runGraph(graph, contextFor(host), { mode: 'play' });
  assert.equal(report.nodes[fmt.id]?.value, '9');
});
