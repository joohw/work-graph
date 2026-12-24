import type { DirtyPlan } from './dirty';
import { inputOf, loadKeys, outputOf, shapeOf, typesMatch, type PortSpec, type Shape } from './ports';
import { flagOf, kindOf, numberOf, portTypeOf, type KindSpec } from './registry';
import { isMatrix } from './values';
import {
  Fault,
  keyOf,
  messageOf,
  type Context,
  type EdgeRecord,
  type GraphRecord,
  type Host,
  type NodeRecord,
  type Ref,
  type Result,
  type RunMode,
  type RunReport,
  type RunTrigger,
  type Value,
} from './types';

// A wire into a node, and the output port it leaves from. `from` is unset when the source cannot run.
interface Wire {
  edge: EdgeRecord;
  from?: PortSpec;
}

// A node as the runner sees it before it runs.
interface Plan {
  node: NodeRecord;
  kind?: KindSpec;
  shape: Shape;
  // Wires into fixed inputs, by handle.
  fixed: Map<string, Wire>;
  // Wires into numbered inputs (`in-0`, `in-1`, ...), in port order.
  numbered: Array<{ index: number; wire: Wire }>;
  // Set when the node cannot run: its own shape is invalid, or a wire into it is not.
  fault?: Fault;
}

export interface BaseReuse {
  report: RunReport;
  dirty: DirtyPlan;
}

// What one graph level runs with. A block runs its inner graph with its own path, origin and boundary values.
interface Frame {
  ctx: Context;
  mode: RunMode;
  report: RunReport;
  path: string[];
  modules: readonly string[];
  // When the level starts on the run timeline.
  origin: number;
  // Values arriving at the level's boundary input nodes, by node id.
  boundary: ReadonlyMap<string, Value>;
  base?: BaseReuse;
  trigger?: RunTrigger;
  // When a trigger isolates one branch on the top graph, only nodes in this set execute.
  activeTopNodes?: ReadonlySet<string>;
}

interface Scope extends Frame {
  plans: Map<string, Plan>;
  nodes: Map<string, Result>;
  // Output port results, keyed by `${nodeId}:${portKey}`.
  ports: Map<string, Result>;
}

interface Gathered {
  inputs: Array<{ key: string; result: Result }>;
  start: number;
  blocked?: Result;
  waiting: boolean;
}

export interface RunOptions {
  mode: RunMode;
  // The file this graph is, when it is a module. A module may not reference itself.
  modulePath?: string;
  // Settled results from a previous run and the dirty keys that must be recomputed.
  base?: BaseReuse;
  // Optional trigger that executes only its downstream branch (and required static ancestors).
  trigger?: RunTrigger;
}

export async function runGraph(graph: GraphRecord, ctx: Context, options: RunOptions): Promise<RunReport> {
  const report: RunReport = { nodes: {}, ports: {} };
  const modules = options.modulePath ? [options.modulePath] : [];
  const activeTopNodes =
    options.mode === 'play' && options.trigger
      ? activeBranchForTrigger(graph, options.trigger.nodeId, ctx.host.kinds)
      : undefined;
  const frame: Omit<Frame, 'boundary'> = {
    ctx,
    mode: options.mode,
    report,
    path: [],
    modules,
    origin: 0,
    ...(options.base ? { base: options.base } : {}),
    ...(options.trigger ? { trigger: options.trigger } : {}),
    ...(activeTopNodes ? { activeTopNodes } : {}),
  };
  if (options.mode === 'test') {
    const { bindings, faults } = bindTests(graph, ctx.host.kinds);
    if (faults.size > 0) {
      for (const [id, fault] of faults) report.nodes[id] = failure([], id, fault, 0);
      return report;
    }
    await runLevel(graph, { ...frame, boundary: bindings });
    return report;
  }
  await runLevel(graph, { ...frame, boundary: new Map() });
  return report;
}

// A test run binds each test input to one boundary input of the graph. Every problem is reported on the node that has it,
// and nothing runs.
function bindTests(graph: GraphRecord, kinds: readonly KindSpec[]): { bindings: Map<string, Value>; faults: Map<string, Fault> } {
  const entries = new Map(
    graph.nodes.filter((n) => kindOf(kinds, n.type)?.role === 'boundaryIn').map((n) => [n.id, n] as const),
  );
  const bindings = new Map<string, Value>();
  const faults = new Map<string, Fault>();
  for (const node of graph.nodes) {
    if (kindOf(kinds, node.type)?.role !== 'testInput') continue;
    const data = node.data ?? {};
    const port = typeof data.port === 'string' ? data.port : '';
    const entry = entries.get(port);
    if (!port) faults.set(node.id, new Fault('test.unbound', '未绑定入口'));
    else if (!entry) faults.set(node.id, new Fault('test.port_missing', '绑定的入口已不存在'));
    else if (bindings.has(port)) faults.set(node.id, new Fault('test.duplicate', '这个入口已有另一个测试输入'));
    else if (!typesMatch('number', portTypeOf(entry.data ?? {})))
      faults.set(node.id, new Fault('test.type_mismatch', '测试输入是数字，但入口不接受数字'));
    else bindings.set(port, numberOf(data, 'value', 0));
  }
  for (const entry of entries.values()) {
    if (!bindings.has(entry.id)) faults.set(entry.id, new Fault('test.missing_input', '没有测试输入，不可测'));
  }
  return { bindings, faults };
}

function planLevel(graph: GraphRecord, host: Host, modules: readonly string[]): Map<string, Plan> {
  const plans = new Map<string, Plan>();
  for (const node of graph.nodes) {
    if (plans.has(node.id)) throw new Fault('document.invalid', `节点 id 重复：${node.id}`);
    const shape = shapeOf(node, host, modules);
    plans.set(node.id, { node, kind: kindOf(host.kinds, node.type), shape, fixed: new Map(), numbered: [], fault: shape.fault });
  }
  for (const edge of graph.edges) {
    const src = plans.get(edge.source);
    const dst = plans.get(edge.target);
    if (!src || !dst) throw new Fault('document.invalid', `连线 ${edge.id} 连到了不存在的节点`);
    if (dst.fault) continue;
    const input = inputOf(dst.shape.ports, edge.targetHandle);
    if (input instanceof Fault) {
      dst.fault = input;
      continue;
    }
    let from: PortSpec | undefined;
    if (!src.shape.fault) {
      const out = outputOf(src.shape.ports, edge.sourceHandle);
      if (out instanceof Fault) {
        dst.fault = out;
        continue;
      }
      from = out;
    }
    const type = input.kind === 'fixed' ? input.port.type : input.type;
    if (from && !typesMatch(from.type, type)) {
      dst.fault = new Fault('port.type_mismatch', `类型不匹配：${from.type} 不能连到 ${type}`);
      continue;
    }
    const wire: Wire = { edge, from };
    if (input.kind === 'numbered') {
      dst.numbered.push({ index: input.index, wire });
      continue;
    }
    if (dst.fixed.has(input.port.handle)) {
      dst.fault = new Fault('port.occupied', '这个输入已经有一条连线');
      continue;
    }
    dst.fixed.set(input.port.handle, wire);
  }
  for (const plan of plans.values()) plan.numbered.sort((a, b) => a.index - b.index);
  return plans;
}

// Groups the nodes into the layers the protocol defines: by rank (the longest path from a node with no inputs), each
// layer sorted by id. No wire joins two nodes of one layer, so a layer's nodes can run at the same time.
// Throws edge.cycle when the level has a loop.
function layersOfLevel(plans: Map<string, Plan>, edges: EdgeRecord[]): string[][] {
  const pending = new Map<string, number>();
  const after = new Map<string, string[]>();
  const rank = new Map<string, number>();
  for (const id of plans.keys()) {
    pending.set(id, 0);
    after.set(id, []);
    rank.set(id, 0);
  }
  for (const edge of edges) {
    pending.set(edge.target, (pending.get(edge.target) ?? 0) + 1);
    after.get(edge.source)?.push(edge.target);
  }
  const ready = [...plans.keys()].filter((id) => pending.get(id) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
    const id = ready.shift() as string;
    order.push(id);
    for (const next of after.get(id) ?? []) {
      rank.set(next, Math.max(rank.get(next) ?? 0, (rank.get(id) ?? 0) + 1));
      const left = (pending.get(next) ?? 0) - 1;
      pending.set(next, left);
      if (left === 0) ready.push(next);
    }
  }
  if (order.length < plans.size) throw new Fault('edge.cycle', '图中有环，不能运行');
  // The order never goes down in rank: a node becomes ready only after every node before it, at a higher rank.
  const layers: string[][] = [];
  let current = -1;
  for (const id of order) {
    const r = rank.get(id) ?? 0;
    if (r !== current) {
      layers.push([]);
      current = r;
    }
    layers[layers.length - 1].push(id);
  }
  return layers;
}

// The layer of each top-level node: the length of the longest path from a node with no inputs. It is the rank
// layersOfLevel groups by, so the nodes of one layer run together, and a layer is one step of a layer run.
export function layersOf(graph: GraphRecord): Map<string, number> {
  const layer = new Map<string, number>();
  const pending = new Map<string, number>();
  const after = new Map<string, string[]>();
  for (const node of graph.nodes) {
    layer.set(node.id, 0);
    pending.set(node.id, 0);
    after.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (!pending.has(edge.target) || !after.has(edge.source)) continue;
    pending.set(edge.target, (pending.get(edge.target) ?? 0) + 1);
    after.get(edge.source)?.push(edge.target);
  }
  const ready = [...pending].filter(([, count]) => count === 0).map(([id]) => id);
  while (ready.length > 0) {
    const id = ready.shift() as string;
    for (const next of after.get(id) ?? []) {
      layer.set(next, Math.max(layer.get(next) ?? 0, (layer.get(id) ?? 0) + 1));
      const left = (pending.get(next) ?? 0) - 1;
      pending.set(next, left);
      if (left === 0) ready.push(next);
    }
  }
  return layer;
}

async function runLevel(graph: GraphRecord, frame: Frame): Promise<Scope> {
  const plans = planLevel(graph, frame.ctx.host, frame.modules);
  const layers = layersOfLevel(plans, graph.edges);
  const scope: Scope = { ...frame, plans, nodes: new Map(), ports: new Map() };
  // The nodes of a layer run at the same time; the next layer starts when every node of this one has settled. They are
  // started in id order, so they reach the gate in that order. A node that throws (run.cancelled at the gate) does not
  // stop the level until its siblings have settled too, so no node is still running when the level ends.
  for (const layer of layers) {
    const settled = await Promise.allSettled(layer.map((id) => runNode(plans.get(id) as Plan, scope)));
    const rejected = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    if (rejected) throw rejected.reason;
  }
  return scope;
}

async function runNode(plan: Plan, scope: Scope): Promise<void> {
  const id = plan.node.id;
  if (scope.path.length === 0 && scope.activeTopNodes && !scope.activeTopNodes.has(id)) {
    if (!preserveFromBase(plan, scope)) record(scope, id, waitingAt(scope, id, scope.origin));
    return;
  }
  if (tryReuseNode(plan, scope)) return;
  await scope.ctx.control?.beforeNode?.(id, scope.path);
  await settle(plan, scope);
  await scope.ctx.control?.afterNode?.(id, scope.path);
}

// Reuses a clean `done` result from the base run without touching the step gate or emitting running events.
// If an upstream node settled as failed, blocked or waiting in this run, reuse is declined so normal blocking applies.
function tryReuseNode(plan: Plan, scope: Scope): boolean {
  const base = scope.base;
  const kind = plan.kind;
  if (!base || !kind || plan.fault) return false;
  if (scope.path.length === 0 && scope.trigger?.nodeId === plan.node.id) return false;
  if (kind.role === 'testInput' && (scope.mode !== 'test' || scope.path.length > 0)) return false;

  const id = plan.node.id;
  const full = keyOf(scope.path, id);
  if (base.dirty.nodes.has(full)) return false;
  const prev = base.report.nodes[full];
  if (!prev || prev.state !== 'done') return false;

  let start = scope.origin;
  if (kind.role !== 'boundaryIn' && kind.role !== 'testInput' && kind.role !== 'load' && kind.role !== 'trigger') {
    const gathered = gather(plan, scope);
    if (gathered.blocked || gathered.waiting) return false;
    start = gathered.start;
  } else if (kind.role === 'boundaryIn' && !scope.boundary.has(id)) {
    return false;
  }

  return copyResultFromBase(plan, scope, prev, start, true);
}

// Copies a non-active node's previous settled result verbatim so triggered runs leave unrelated branches intact.
function preserveFromBase(plan: Plan, scope: Scope): boolean {
  const base = scope.base;
  if (!base) return false;
  const full = keyOf(scope.path, plan.node.id);
  const prev = base.report.nodes[full];
  if (!prev) return false;
  return copyResultFromBase(plan, scope, prev, scope.origin, false);
}

function copyResultFromBase(plan: Plan, scope: Scope, prev: Result, start: number, requireDonePorts: boolean): boolean {
  const base = scope.base!;
  const kind = plan.kind;
  const id = plan.node.id;
  const full = keyOf(scope.path, id);

  if (kind?.role === 'load') {
    const keys = loadKeys(plan.node.data ?? {});
    for (const { id: portKey } of keys) {
      const portFull = `${full}:${portKey}`;
      const portPrev = base.report.ports[portFull];
      if (base.dirty.ports.has(portFull) || !portPrev || (requireDonePorts && portPrev.state !== 'done')) return false;
    }
    for (const { id: portKey } of keys) {
      reusePort(scope, id, portKey, base.report.ports[`${full}:${portKey}`], start);
    }
    reuseRecord(scope, id, prev, start);
    return true;
  }

  if (kind?.role === 'block') {
    for (const port of plan.shape.ports.outputs) {
      const portFull = `${full}:${port.key}`;
      const portPrev = base.report.ports[portFull];
      if (base.dirty.ports.has(portFull) || !portPrev || (requireDonePorts && portPrev.state !== 'done')) return false;
    }
    const prefix = `${full}/`;
    for (const [k, innerRes] of Object.entries(base.report.nodes)) {
      if (k.startsWith(prefix)) scope.report.nodes[k] = cloneAt(innerRes, start);
    }
    for (const [pk, innerPort] of Object.entries(base.report.ports)) {
      if (pk.startsWith(prefix)) scope.report.ports[pk] = cloneAt(innerPort, start);
    }
    for (const port of plan.shape.ports.outputs) {
      reusePort(scope, id, port.key, base.report.ports[`${full}:${port.key}`], start);
    }
    reuseRecord(scope, id, prev, start);
    return true;
  }

  reuseRecord(scope, id, prev, start);
  return true;
}

// Computes the downstream nodes from `triggerNodeId` together with any non-trigger static ancestors they depend on.
export function activeBranchForTrigger(graph: GraphRecord, triggerNodeId: string, kinds: readonly KindSpec[]): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n] as const));
  const out = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const edge of graph.edges) {
    (out.get(edge.source) ?? out.set(edge.source, []).get(edge.source)!).push(edge.target);
    (incoming.get(edge.target) ?? incoming.set(edge.target, []).get(edge.target)!).push(edge.source);
  }
  const active = new Set<string>();
  const downQueue = [triggerNodeId];
  active.add(triggerNodeId);
  for (let i = 0; i < downQueue.length; i++) {
    for (const next of out.get(downQueue[i]) ?? []) {
      if (!active.has(next)) {
        active.add(next);
        downQueue.push(next);
      }
    }
  }
  const ancQueue = [...active];
  for (let i = 0; i < ancQueue.length; i++) {
    for (const src of incoming.get(ancQueue[i]) ?? []) {
      if (active.has(src)) continue;
      if (kindOf(kinds, byId.get(src)?.type)?.role === 'trigger') continue;
      active.add(src);
      ancQueue.push(src);
    }
  }
  return active;
}

function cloneAt(result: Result, time: number): Result {
  return { ...structuredClone(result), start: time, end: time };
}

function reuseRecord(scope: Scope, id: string, prev: Result, time: number): void {
  const next = cloneAt(prev, time);
  scope.nodes.set(id, next);
  scope.report.nodes[keyOf(scope.path, id)] = next;
}

function reusePort(scope: Scope, id: string, key: string, prev: Result, time: number): void {
  const next = cloneAt(prev, time);
  scope.ports.set(`${id}:${key}`, next);
  scope.report.ports[`${keyOf(scope.path, id)}:${key}`] = next;
}

async function settle(plan: Plan, scope: Scope): Promise<void> {
  const id = plan.node.id;
  const kind = plan.kind;
  if (!kind || plan.fault) {
    record(scope, id, failure(scope.path, id, plan.fault ?? new Fault('node.unknown_kind', '未知的节点类型'), scope.origin));
    return;
  }
  switch (kind.role) {
    case 'testInput':
      if (scope.mode === 'test' && scope.path.length === 0) {
        const value = numberOf(plan.node.data ?? {}, 'value', 0);
        record(scope, id, { state: 'done', ref: refOf(scope, id), value, start: scope.origin, end: scope.origin });
      }
      return;
    case 'boundaryIn': {
      const value = scope.boundary.get(id);
      if (value === undefined) record(scope, id, waitingAt(scope, id, scope.origin));
      else record(scope, id, { state: 'done', ref: refOf(scope, id), value, start: scope.origin, end: scope.origin });
      return;
    }
    case 'load':
      settleLoad(plan, scope);
      return;
    case 'trigger': {
      if (scope.path.length === 0 && scope.trigger && id !== scope.trigger.nodeId) {
        record(scope, id, waitingAt(scope, id, scope.origin));
        return;
      }
      const value =
        scope.path.length === 0 && scope.trigger?.nodeId === id && scope.trigger.payload !== undefined
          ? scope.trigger.payload
          : defaultTriggerPayload(plan.node, kind.type);
      record(scope, id, { state: 'done', ref: refOf(scope, id), value, start: scope.origin, end: scope.origin });
      return;
    }
    case 'triggerExit':
      settleTriggerExit(plan, scope);
      return;
    case 'block':
      await settleBlock(plan, scope);
      return;
    default:
      await settleCompute(plan, kind, scope);
  }
}

async function settleCompute(plan: Plan, kind: KindSpec, scope: Scope): Promise<void> {
  const id = plan.node.id;
  const compute = kind.compute;
  if (!compute) return;
  const gathered = gather(plan, scope);
  if (gathered.blocked) {
    record(scope, id, blockedAt(scope, id, gathered.blocked, gathered.start));
    return;
  }
  if (gathered.waiting) {
    record(scope, id, waitingAt(scope, id, gathered.start));
    return;
  }
  const inputs = gathered.inputs.map(({ result }) => result.value as Value);
  const data = plan.node.data ?? {};
  const started = performance.now();
  try {
    const value = await compute(data, inputs, scope.ctx);
    const elapsedMs = performance.now() - started;
    const end = gathered.start + (kind.wait?.(data) ?? 0);
    record(scope, id, { state: 'done', ref: refOf(scope, id), value, start: gathered.start, end, elapsedMs });
  } catch (err) {
    const elapsedMs = performance.now() - started;
    record(scope, id, { ...failure(scope.path, id, faultOf(err), gathered.start, inputs), elapsedMs });
  }
}

// A load node has one output per key. A key that cannot be read fails only its own port.
function settleLoad(plan: Plan, scope: Scope): void {
  const id = plan.node.id;
  const started = performance.now();
  const full = keyOf(scope.path, id);
  const data = plan.node.data ?? {};
  const file = typeof data.file === 'string' ? data.file : '';
  const keys = loadKeys(data);
  const base = scope.base;
  const needRead = keys.some(({ id: portKey }) => {
    const portFull = `${full}:${portKey}`;
    return !base || base.dirty.ports.has(portFull) || base.report.ports[portFull]?.state !== 'done';
  });
  let weights: Record<string, unknown> | undefined;
  let fileFault: Fault | undefined;
  if (keys.length > 0 && needRead) {
    try {
      weights = scope.ctx.host.readWeights(file);
    } catch (err) {
      fileFault = new Fault('load.unreadable', messageOf(err));
    }
  }
  let first: Fault | undefined;
  for (const { id: portKey, key } of keys) {
    const portFull = `${full}:${portKey}`;
    const prevPort = base && !base.dirty.ports.has(portFull) ? base.report.ports[portFull] : undefined;
    if (prevPort?.state === 'done') {
      reusePort(scope, id, portKey, prevPort, scope.origin);
      continue;
    }
    try {
      if (!weights) throw fileFault ?? new Fault('load.unreadable', `读不到 ${file}`);
      const value = weights[key];
      if (!isMatrix(value)) throw new Fault('load.missing', `${file} 里没有矩阵 ${key}`);
      recordPort(scope, id, portKey, { state: 'done', ref: refOf(scope, id), value, start: scope.origin, end: scope.origin });
    } catch (err) {
      const fault = faultOf(err);
      first ??= fault;
      recordPort(scope, id, portKey, failure(scope.path, id, fault, scope.origin));
    }
  }
  const elapsedMs = performance.now() - started;
  if (first) record(scope, id, { ...failure(scope.path, id, first, scope.origin), elapsedMs });
  else record(scope, id, { state: 'done', ref: refOf(scope, id), start: scope.origin, end: scope.origin, elapsedMs });
}

// A block runs its inner graph once its inputs have values. Its output ports take the values of the inner boundary
// outputs. An error inside it fails the block, and the block's rootCause is the inner node that failed.
async function settleBlock(plan: Plan, scope: Scope): Promise<void> {
  const id = plan.node.id;
  const block = plan.shape.block;
  if (!block) return;
  const gathered = gather(plan, scope);
  if (gathered.blocked) {
    record(scope, id, blockedAt(scope, id, gathered.blocked, gathered.start));
    return;
  }
  if (gathered.waiting) {
    record(scope, id, waitingAt(scope, id, gathered.start));
    return;
  }
  const boundary = new Map(gathered.inputs.map(({ key, result }) => [key, result.value as Value] as const));
  const modules = block.modulePath ? [...scope.modules, block.modulePath] : scope.modules;
  const started = performance.now();
  const inner = await runLevel(block.graph, {
    ctx: scope.ctx,
    mode: scope.mode,
    report: scope.report,
    path: [...scope.path, id],
    modules,
    origin: gathered.start,
    boundary,
    ...(scope.base ? { base: scope.base } : {}),
  }).catch((err: unknown) => faultOf(err));
  const elapsedMs = performance.now() - started;
  if (inner instanceof Fault) {
    record(scope, id, { ...failure(scope.path, id, inner, gathered.start), elapsedMs });
    return;
  }
  const inside = [...inner.nodes.values()];
  const outs = block.graph.nodes.filter((n) => kindOf(scope.ctx.host.kinds, n.type)?.role === 'boundaryOut');
  for (const out of outs) {
    const port = inner.nodes.get(out.id);
    if (port) {
      // A port result is a value on the block's boundary, not a computation of its own: elapsedMs belongs to nodes only.
      const { elapsedMs: _elapsedMs, ...value } = port;
      recordPort(scope, id, out.id, value);
    }
  }
  const end = Math.max(gathered.start, ...inside.map((r) => r.end));
  const failed = inside.find((r) => r.state === 'failed');
  if (failed) {
    record(scope, id, {
      state: 'failed',
      ref: refOf(scope, id),
      error: failed.error,
      rootCause: failed.rootCause ?? failed.ref,
      start: gathered.start,
      end,
      elapsedMs,
    });
    return;
  }
  const done = outs.every((o) => inner.nodes.get(o.id)?.state === 'done');
  record(scope, id, {
    state: done ? 'done' : 'waiting',
    ref: refOf(scope, id),
    start: gathered.start,
    end,
    ...(done ? { elapsedMs } : {}),
  });
}

// The results of a node's wires, in input order: fixed inputs in port order, then numbered inputs.
function gather(plan: Plan, scope: Scope): Gathered {
  const wires: Array<{ key: string; wire: Wire }> = [];
  let waiting = false;
  for (const port of plan.shape.ports.inputs) {
    const wire = plan.fixed.get(port.handle);
    if (wire) wires.push({ key: port.key, wire });
    else waiting = true;
  }
  for (const { index, wire } of plan.numbered) wires.push({ key: `in-${index}`, wire });
  const inputs: Array<{ key: string; result: Result }> = [];
  let start = scope.origin;
  for (const { key, wire } of wires) {
    const result = sourceResult(wire, scope);
    if (!result) {
      waiting = true;
      continue;
    }
    inputs.push({ key, result });
    start = Math.max(start, result.end);
  }
  if (inputs.some(({ result }) => result.state === 'waiting')) waiting = true;
  const blocked = inputs.map(({ result }) => result).find((r) => r.state === 'failed' || r.state === 'blocked');
  return { inputs, start, blocked, waiting };
}

function sourceResult(wire: Wire, scope: Scope): Result | undefined {
  const { source } = wire.edge;
  if (wire.from) {
    const port = scope.ports.get(`${source}:${wire.from.key}`);
    if (port) return port;
  }
  return scope.nodes.get(source);
}

function refOf(scope: Pick<Scope, 'path'>, id: string): Ref {
  return { path: scope.path, nodeId: id };
}

function failure(path: string[], id: string, fault: Fault, start: number, inputs?: Value[]): Result {
  const ref: Ref = { path, nodeId: id };
  return {
    state: 'failed',
    ref,
    error: { code: fault.code, message: fault.message, line: fault.line },
    rootCause: ref,
    inputs,
    start,
    end: start,
  };
}

function blockedAt(scope: Scope, id: string, bad: Result, start: number): Result {
  return {
    state: 'blocked',
    ref: refOf(scope, id),
    blockedBy: bad.ref,
    rootCause: bad.rootCause ?? bad.ref,
    start,
    end: start,
  };
}

function waitingAt(scope: Scope, id: string, start: number): Result {
  return { state: 'waiting', ref: refOf(scope, id), start, end: start };
}

function defaultTriggerPayload(node: NodeRecord, type: string): Value {
  const data = node.data ?? {};
  if (type === 'triggerWebhook') {
    const sample = typeof data.samplePayload === 'string' && data.samplePayload.trim() ? data.samplePayload : '';
    return sample || JSON.stringify({ type: 'webhook', method: 'MANUAL', body: {} });
  }
  return JSON.stringify({
    type: 'timer',
    manual: true,
    intervalSec: numberOf(data, 'intervalSec', 60),
  });
}

function isTruthyExitValue(value: Value): boolean {
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized !== '' && normalized !== 'false' && normalized !== '0' && normalized !== 'null' && normalized !== 'undefined';
  }
  return value.length > 0;
}

function settleTriggerExit(plan: Plan, scope: Scope): void {
  const id = plan.node.id;
  const gathered = gather(plan, scope);
  if (gathered.blocked) {
    record(scope, id, blockedAt(scope, id, gathered.blocked, gathered.start));
    return;
  }
  if (gathered.waiting) {
    record(scope, id, waitingAt(scope, id, gathered.start));
    return;
  }
  const value = gathered.inputs[0]?.result.value;
  const onlyTruthy = flagOf(plan.node.data ?? {}, 'onlyTruthy', false);
  const shouldExit = !onlyTruthy || (value !== undefined && isTruthyExitValue(value));
  record(scope, id, { state: 'done', ref: refOf(scope, id), value, start: gathered.start, end: gathered.start });
  if (shouldExit) scope.report.exitRequested = true;
}

function faultOf(err: unknown): Fault {
  return err instanceof Fault ? err : new Fault('compute.failed', messageOf(err));
}

function record(scope: Scope, id: string, result: Result): void {
  scope.nodes.set(id, result);
  scope.report.nodes[keyOf(scope.path, id)] = result;
  scope.ctx.control?.onNode?.(keyOf(scope.path, id), result);
}

function recordPort(scope: Scope, id: string, key: string, result: Result): void {
  scope.ports.set(`${id}:${key}`, result);
  scope.report.ports[`${keyOf(scope.path, id)}:${key}`] = result;
  scope.ctx.control?.onPort?.(`${keyOf(scope.path, id)}:${key}`, result);
}
