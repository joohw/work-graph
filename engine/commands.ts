import { isGraphRecord } from './blocks';
import { idsOf, newId, readGraph, FORMAT_NAME, FORMAT_VERSION } from './document';
import { checkConnection, inputOf, NOTE_HANDLE, shapeOf, type NodePorts } from './ports';
import { kindOf, type KindSpec } from './registry';
import { groupNodes, ungroupNode } from './structure';
import { Fault, type EdgeRecord, type GraphRecord, type Host, type NodeRecord } from './types';

type Data = Record<string, unknown>;

export interface Point {
  x: number;
  y: number;
}

// Every command may name the clusters it acts in, outermost first. Without a scope it acts on the top graph.
type Scoped<T> = T & { scope?: string[] };

export type Command =
  | { name: 'doc.replace'; payload: { document: unknown } }
  | { name: 'node.add'; payload: Scoped<{ kind: string; position: Point; data?: Data }> }
  | { name: 'node.move'; payload: Scoped<{ moves: { id: string; position: Point }[] }> }
  | { name: 'node.setData'; payload: Scoped<{ id: string; patch: Data }> }
  | { name: 'node.remove'; payload: Scoped<{ ids: string[] }> }
  | { name: 'node.paste'; payload: Scoped<{ nodes: NodeRecord[]; edges: EdgeRecord[]; anchor?: Point }> }
  | {
      name: 'edge.connect';
      payload: Scoped<{ source: string; sourceHandle?: string | null; target: string; targetHandle?: string | null; replace?: boolean }>;
    }
  | { name: 'edge.disconnect'; payload: Scoped<{ ids: string[] }> }
  | { name: 'block.group'; payload: Scoped<{ ids: string[]; label?: string }> }
  | { name: 'block.ungroup'; payload: Scoped<{ id: string }> };

type EditCommand = Exclude<Command, { name: 'doc.replace' }>;

export interface CommandContext {
  host: Host;
  modules?: readonly string[];
}

export interface Applied {
  graph: GraphRecord;
  result: Data;
}

type Fresh = (prefix: string) => string;

interface Step {
  level: GraphRecord;
  result: Data;
}

// Applies one document command and returns the new graph with the command's result, or the fault that refuses it.
// A refused command changes nothing: the graph passed in is never modified.
export function applyCommand(graph: GraphRecord, command: Command, ctx: CommandContext): Applied | Fault {
  if (command.name === 'doc.replace') {
    const next = readGraph(command.payload.document);
    return next instanceof Fault ? next : { graph: next, result: {} };
  }
  const taken = idsOf(graph);
  const fresh: Fresh = (prefix) => {
    let id = newId(prefix);
    while (taken.has(id)) id = newId(prefix);
    taken.add(id);
    return id;
  };
  let result: Data = {};
  const edited = inScope(graph, command.payload.scope ?? [], (level) => {
    const step = editLevel(level, command, ctx, fresh);
    if (step instanceof Fault) return step;
    result = step.result;
    return step.level;
  });
  return edited instanceof Fault ? edited : { graph: edited, result };
}

// Runs an edit on the graph level that a scope names. The levels above it are rebuilt around the edited one.
function inScope(
  graph: GraphRecord,
  scope: readonly string[],
  edit: (level: GraphRecord) => GraphRecord | Fault,
): GraphRecord | Fault {
  if (scope.length === 0) return edit(graph);
  const [id, ...rest] = scope;
  const index = graph.nodes.findIndex((n) => n.id === id && n.type === 'cluster' && isGraphRecord(n.data?.graph));
  if (index < 0) return notFound(id, '没有集群');
  const inner = inScope(graph.nodes[index].data?.graph as GraphRecord, rest, edit);
  if (inner instanceof Fault) return inner;
  return { ...graph, nodes: graph.nodes.map((n, i) => (i === index ? { ...n, data: { ...n.data, graph: inner } } : n)) };
}

function editLevel(level: GraphRecord, command: EditCommand, ctx: CommandContext, fresh: Fresh): Step | Fault {
  switch (command.name) {
    case 'node.add':
      return addNode(level, command.payload, ctx.host.kinds, fresh);
    case 'node.move':
      return moveNodes(level, command.payload.moves);
    case 'node.setData':
      return setData(level, command.payload.id, command.payload.patch);
    case 'node.remove':
      return removeNodes(level, command.payload.ids);
    case 'node.paste':
      return pasteNodes(level, command.payload, fresh);
    case 'edge.connect':
      return connect(level, command.payload, ctx, fresh);
    case 'edge.disconnect':
      return disconnect(level, command.payload.ids);
    case 'block.group': {
      const clusterId = fresh('cluster');
      const grouped = groupNodes(level, command.payload.ids, { clusterId, label: command.payload.label ?? 'Cluster' });
      return grouped instanceof Fault ? grouped : { level: grouped, result: { id: clusterId } };
    }
    case 'block.ungroup': {
      const ungrouped = ungroupNode(level, command.payload.id);
      return ungrouped instanceof Fault ? ungrouped : { level: ungrouped, result: {} };
    }
  }
}

function notFound(id: string, what = '节点不存在'): Fault {
  return new Fault('node.not_found', `${what}：${id}`);
}

function hasNode(level: GraphRecord, id: string): boolean {
  return level.nodes.some((n) => n.id === id);
}

function addNode(level: GraphRecord, p: { kind: string; position: Point; data?: Data }, kinds: readonly KindSpec[], fresh: Fresh): Step | Fault {
  const kind = kindOf(kinds, p.kind);
  if (!kind) return new Fault('node.unknown_kind', `未知的节点类型：${p.kind}`);
  if (kind.type === 'cluster') return new Fault('document.invalid', '集群只能用打组创建');
  const id = fresh(kind.type);
  const node: NodeRecord = {
    id,
    type: kind.type,
    position: { x: p.position.x, y: p.position.y },
    data: { ...structuredClone(kind.defaultData), ...(p.data ?? {}) },
  };
  return { level: { ...level, nodes: [...level.nodes, node] }, result: { id } };
}

function moveNodes(level: GraphRecord, moves: { id: string; position: Point }[]): Step | Fault {
  for (const m of moves) if (!hasNode(level, m.id)) return notFound(m.id);
  const at = new Map(moves.map((m) => [m.id, m.position] as const));
  const nodes = level.nodes.map((n): NodeRecord => {
    const p = at.get(n.id);
    return p ? { ...n, position: { x: p.x, y: p.y } } : n;
  });
  return { level: { ...level, nodes }, result: {} };
}

function setData(level: GraphRecord, id: string, patch: Data): Step | Fault {
  if (!hasNode(level, id)) return notFound(id);
  const nodes = level.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n));
  return { level: { ...level, nodes }, result: {} };
}

// Removes the nodes and every edge that touches them. A cluster takes its inner graph with it.
function removeNodes(level: GraphRecord, ids: string[]): Step | Fault {
  for (const id of ids) if (!hasNode(level, id)) return notFound(id);
  const gone = new Set(ids);
  return {
    level: {
      nodes: level.nodes.filter((n) => !gone.has(n.id)),
      edges: level.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)),
    },
    result: {},
  };
}

function disconnect(level: GraphRecord, ids: string[]): Step | Fault {
  for (const id of ids) {
    if (!level.edges.some((e) => e.id === id)) return new Fault('edge.not_found', `连线不存在：${id}`);
  }
  const gone = new Set(ids);
  return { level: { ...level, edges: level.edges.filter((e) => !gone.has(e.id)) }, result: {} };
}

// Pastes nodes and the edges between them. Every id in the pasted graph is new, cluster insides included, and the
// handles that name a cluster's ports follow the renamed boundary nodes. With an anchor the top-left corner of the
// pasted nodes moves there; without one they keep their positions.
function pasteNodes(
  level: GraphRecord,
  p: { nodes: NodeRecord[]; edges: EdgeRecord[]; anchor?: Point },
  fresh: Fresh,
): Step | Fault {
  const top = new Set(p.nodes.map((n) => n.id));
  const checked = readGraph({
    format: FORMAT_NAME,
    version: FORMAT_VERSION,
    nodes: p.nodes,
    edges: p.edges.filter((e) => top.has(e.source) && top.has(e.target)),
  });
  if (checked instanceof Fault) return checked;
  const pasted = renamed(checked, fresh);
  const nodes = pasted.nodes.map((n): NodeRecord => {
    if (!p.anchor || !n.position) return n;
    return { ...n, position: { x: n.position.x - originX(checked) + p.anchor.x, y: n.position.y - originY(checked) + p.anchor.y } };
  });
  return {
    level: { nodes: [...level.nodes, ...nodes], edges: [...level.edges, ...pasted.edges] },
    result: { ids: nodes.map((n) => n.id) },
  };
}

function originX(graph: GraphRecord): number {
  return Math.min(...graph.nodes.map((n) => n.position?.x ?? 0));
}

function originY(graph: GraphRecord): number {
  return Math.min(...graph.nodes.map((n) => n.position?.y ?? 0));
}

// The same graph with every node and edge id replaced, cluster insides included. Handles of the form `in-<id>` or
// `out-<id>` follow the id they name, so a cluster's ports still reach the same boundary nodes.
function renamed(graph: GraphRecord, fresh: Fresh): GraphRecord {
  const names = new Map<string, string>();
  const plan = (level: GraphRecord) => {
    for (const n of level.nodes) {
      names.set(n.id, fresh(n.type ?? 'node'));
      if (isGraphRecord(n.data?.graph)) plan(n.data.graph);
    }
    for (const e of level.edges) names.set(e.id, fresh('e'));
  };
  plan(graph);
  const handle = (h: string | null | undefined): string | null | undefined => {
    const match = h ? /^(in|out)-(.+)$/.exec(h) : null;
    const to = match ? names.get(match[2]) : undefined;
    return match && to ? `${match[1]}-${to}` : h;
  };
  const rewrite = (level: GraphRecord): GraphRecord => ({
    nodes: level.nodes.map((n) => {
      const inner = n.data?.graph;
      const data = isGraphRecord(inner) ? { ...n.data, graph: rewrite(inner) } : n.data;
      return { ...n, id: names.get(n.id) ?? n.id, data };
    }),
    edges: level.edges.map((e) => ({
      ...e,
      id: names.get(e.id) ?? e.id,
      source: names.get(e.source) ?? e.source,
      target: names.get(e.target) ?? e.target,
      sourceHandle: handle(e.sourceHandle),
      targetHandle: handle(e.targetHandle),
    })),
  });
  return rewrite(graph);
}

// A fixed input is the same input whether the edge names it or leaves the handle empty.
function sameFixedInput(ports: NodePorts, handle: string | null | undefined, port: string): boolean {
  const input = inputOf(ports, handle);
  return !(input instanceof Fault) && input.kind === 'fixed' && input.port.handle === port;
}

// Adds a wire after checking it. With `replace`, the wire already in a fixed input is removed first.
function connect(
  level: GraphRecord,
  p: { source: string; sourceHandle?: string | null; target: string; targetHandle?: string | null; replace?: boolean },
  ctx: CommandContext,
  fresh: Fresh,
): Step | Fault {
  const modules = ctx.modules ?? [];
  let edges = level.edges;
  const source = level.nodes.find((n) => n.id === p.source);
  const target = level.nodes.find((n) => n.id === p.target);
  const isNote = kindOf(ctx.host.kinds, source?.type)?.role === 'note';
  if (!isNote && p.replace && target) {
    const ports = shapeOf(target, ctx.host, modules).ports;
    const wanted = inputOf(ports, p.targetHandle);
    if (!(wanted instanceof Fault) && wanted.kind === 'fixed') {
      const port = wanted.port.handle;
      edges = edges.filter((e) => !(e.target === p.target && sameFixedInput(ports, e.targetHandle, port)));
    }
  }
  const fault = checkConnection(
    { nodes: level.nodes, edges },
    { source: p.source, sourceHandle: p.sourceHandle, target: p.target, targetHandle: p.targetHandle },
    ctx.host,
    modules,
  );
  if (fault) return fault;
  const edge: EdgeRecord = {
    id: fresh('e'),
    source: p.source,
    sourceHandle: isNote ? (p.sourceHandle ?? NOTE_HANDLE) : (p.sourceHandle ?? null),
    target: p.target,
    targetHandle: isNote ? (p.targetHandle ?? NOTE_HANDLE) : (p.targetHandle ?? null),
  };
  return { level: { ...level, edges: [...edges, edge] }, result: { id: edge.id } };
}
