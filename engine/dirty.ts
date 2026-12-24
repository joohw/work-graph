import { isGraphRecord } from './blocks';
import { inputOf, loadKeys, outputOf, shapeOf, typesMatch, type PortSpec, type Shape } from './ports';
import { kindOf, numberOf, portTypeOf, type Data, type KindSpec } from './registry';
import {
  Fault,
  keyOf,
  messageOf,
  type EdgeRecord,
  type GraphRecord,
  type Host,
  type NodeRecord,
  type Result,
  type RunMode,
  type RunReport,
} from './types';

// A complete program snapshot: the entry graph together with every subgraph module it can reach.
export interface GraphTree {
  graph: GraphRecord;
  modules?: Readonly<Record<string, GraphRecord>>;
}

// Keys invalidated between two graph trees. Node keys match `RunReport.nodes` ("a", "c1/f"); port keys match
// `RunReport.ports` ("c1:out1", "load1:w1").
export interface DirtyPlan {
  nodes: Set<string>;
  ports: Set<string>;
}

export interface ModuleSnapshot {
  modules: Record<string, GraphRecord>;
  errors: Record<string, string>;
}

interface WireRef {
  edge: EdgeRecord;
  from?: PortSpec;
}

interface LevelPlan {
  node: NodeRecord;
  kind?: KindSpec;
  shape: Shape;
  fixed: Map<string, WireRef>;
  numbered: Array<{ index: number; wire: WireRef }>;
  incomingSig: string[];
  fault?: Fault;
}

interface LevelDirty {
  dirtyLocalNodes: Set<string>;
  hasDirty: boolean;
}

// Walks the entry graph and every cluster or referenced subgraph it reaches, reading each module file at most once.
// Unreadable modules record their error message so a run against the snapshot reports the same fault without re-reading disk.
export function collectModules(graph: GraphRecord, readModule: (path: string) => unknown): ModuleSnapshot {
  const modules: Record<string, GraphRecord> = {};
  const errors: Record<string, string> = {};
  const seen = new Set<string>();

  const walk = (level: GraphRecord) => {
    for (const node of level.nodes) {
      const data = node.data ?? {};
      if (node.type === 'cluster') {
        if (isGraphRecord(data.graph)) walk(data.graph);
        continue;
      }
      if (node.type !== 'graphRef') continue;
      const path = typeof data.path === 'string' ? data.path : '';
      if (!path || seen.has(path)) continue;
      seen.add(path);
      try {
        const raw = readModule(path);
        if (isGraphRecord(raw)) {
          modules[path] = { nodes: structuredClone(raw.nodes), edges: structuredClone(raw.edges) };
          walk(modules[path]);
        }
      } catch (err) {
        errors[path] = messageOf(err);
      }
    }
  };

  walk(graph);
  return { modules, errors };
}

// Builds an in-memory Host backed by a captured module snapshot. Missing modules replay their captured error if any.
export function hostWithModules(
  base: Host,
  modules: Readonly<Record<string, GraphRecord>>,
  errors: Readonly<Record<string, string>> = {},
): Host {
  return {
    get kinds() {
      return base.kinds;
    },
    readModule: (path: string) => {
      if (Object.hasOwn(modules, path)) return modules[path];
      if (Object.hasOwn(errors, path)) throw new Error(errors[path]);
      return base.readModule(path);
    },
    readWeights: (file: string) => base.readWeights(file),
  };
}

function treeHost(modules: Readonly<Record<string, GraphRecord>>, kinds: readonly KindSpec[]): Host {
  return {
    kinds,
    readModule: (path: string) => {
      if (Object.hasOwn(modules, path)) return modules[path];
      throw new Error(`读不到子图：${path}`);
    },
    readWeights: () => ({}),
  };
}

// Computes which nodes and output ports in `next` cannot reuse their settled results from `base`.
// Editing a node invalidates only that node and its downstream successors, penetrating clusters and subgraphs by port.
export function dirtyBetween(
  base: GraphTree,
  next: GraphTree,
  kinds: readonly KindSpec[],
  mode: RunMode = 'play',
  forceDirtyIds?: ReadonlySet<string>,
): DirtyPlan {
  const out: DirtyPlan = { nodes: new Set(), ports: new Set() };
  const baseHost = treeHost(base.modules ?? {}, kinds);
  const nextHost = treeHost(next.modules ?? {}, kinds);

  const topDirtyEntries = new Set<string>();
  if (mode === 'test') {
    const baseTests = inspectTestBindings(base.graph, kinds);
    const nextTests = inspectTestBindings(next.graph, kinds);
    const baseById = new Map(base.graph.nodes.map((n) => [n.id, n] as const));
    for (const node of next.graph.nodes) {
      if (kindOf(kinds, node.type)?.role !== 'testInput') continue;
      const prev = baseById.get(node.id);
      if (
        !prev ||
        !sameNodeConfig(prev, node, kindOf(kinds, node.type)) ||
        baseTests.faults.get(node.id) !== nextTests.faults.get(node.id)
      ) {
        out.nodes.add(node.id);
      }
    }
    // When test bindings are invalid, runGraph aborts before running any node, so no previous done result remains valid.
    if (nextTests.faults.size > 0) {
      markAllInLevel(next.graph, nextHost, [], [], mode, out);
      return out;
    }
    for (const node of next.graph.nodes) {
      if (kindOf(kinds, node.type)?.role !== 'boundaryIn') continue;
      if (baseTests.faults.size > 0 || baseTests.bindings.get(node.id) !== nextTests.bindings.get(node.id)) {
        topDirtyEntries.add(node.id);
      }
    }
  }

  analyzeLevel(base.graph, next.graph, baseHost, nextHost, [], [], mode, topDirtyEntries, out, forceDirtyIds);
  return out;
}

// Pre-populates a new run's report with clean `done` results from a base run that still exist in `next`.
// Settled timestamps are reset to 0 so reused results appear settled immediately without shifting downstream timings.
export function seedReport(
  baseReport: RunReport,
  dirty: DirtyPlan,
  next: GraphTree,
  kinds: readonly KindSpec[],
  mode: RunMode,
): RunReport {
  const host = treeHost(next.modules ?? {}, kinds);
  const validNodes = new Set<string>();
  const validPorts = new Set<string>();
  collectValidKeys(next.graph, host, [], [], mode, validNodes, validPorts);

  const nodes: Record<string, Result> = {};
  const ports: Record<string, Result> = {};
  for (const [key, res] of Object.entries(baseReport.nodes)) {
    if (!validNodes.has(key) || dirty.nodes.has(key) || res.state !== 'done') continue;
    nodes[key] = { ...structuredClone(res), start: 0, end: 0 };
  }
  for (const [key, res] of Object.entries(baseReport.ports)) {
    if (!validPorts.has(key) || dirty.ports.has(key) || res.state !== 'done') continue;
    ports[key] = { ...structuredClone(res), start: 0, end: 0 };
  }
  return { nodes, ports };
}

function collectValidKeys(
  graph: GraphRecord,
  host: Host,
  path: readonly string[],
  modules: readonly string[],
  mode: RunMode,
  nodes: Set<string>,
  ports: Set<string>,
): void {
  for (const node of graph.nodes) {
    const kind = kindOf(host.kinds, node.type);
    if (!isExecutableRole(kind, mode, path.length)) continue;
    const full = keyOf(path, node.id);
    nodes.add(full);
    const shape = shapeOf(node, host, modules);
    if (kind?.role === 'load' || kind?.role === 'block') {
      for (const port of shape.ports.outputs) ports.add(`${full}:${port.key}`);
    }
    if (kind?.role === 'block' && shape.block && !shape.fault) {
      const childModules = shape.block.modulePath ? [...modules, shape.block.modulePath] : modules;
      collectValidKeys(shape.block.graph, host, [...path, node.id], childModules, mode, nodes, ports);
    }
  }
}

function inspectTestBindings(
  graph: GraphRecord,
  kinds: readonly KindSpec[],
): { bindings: Map<string, number>; faults: Map<string, string> } {
  const entries = new Map(
    graph.nodes.filter((n) => kindOf(kinds, n.type)?.role === 'boundaryIn').map((n) => [n.id, n] as const),
  );
  const bindings = new Map<string, number>();
  const faults = new Map<string, string>();
  for (const node of graph.nodes) {
    if (kindOf(kinds, node.type)?.role !== 'testInput') continue;
    const data = node.data ?? {};
    const port = typeof data.port === 'string' ? data.port : '';
    const entry = entries.get(port);
    if (!port) faults.set(node.id, 'test.unbound');
    else if (!entry) faults.set(node.id, 'test.port_missing');
    else if (bindings.has(port)) faults.set(node.id, 'test.duplicate');
    else if (!typesMatch('number', portTypeOf(entry.data ?? {}))) faults.set(node.id, 'test.type_mismatch');
    else bindings.set(port, numberOf(data, 'value', 0));
  }
  for (const entry of entries.values()) {
    if (!bindings.has(entry.id)) faults.set(entry.id, 'test.missing_input');
  }
  return { bindings, faults };
}

function planInTree(graph: GraphRecord, host: Host, modules: readonly string[]): Map<string, LevelPlan> {
  const plans = new Map<string, LevelPlan>();
  for (const node of graph.nodes) {
    if (plans.has(node.id)) continue;
    const shape = shapeOf(node, host, modules);
    plans.set(node.id, {
      node,
      kind: kindOf(host.kinds, node.type),
      shape,
      fixed: new Map(),
      numbered: [],
      incomingSig: [],
      fault: shape.fault,
    });
  }
  for (const edge of graph.edges) {
    const src = plans.get(edge.source);
    const dst = plans.get(edge.target);
    if (!dst) continue;
    const input = inputOf(dst.shape.ports, edge.targetHandle);
    const slotSig =
      input instanceof Fault
        ? `raw:${edge.targetHandle ?? ''}`
        : input.kind === 'fixed'
          ? `fixed:${input.port.handle}`
          : `num:${input.index}`;
    const outPort = src && !src.shape.fault ? outputOf(src.shape.ports, edge.sourceHandle) : undefined;
    const srcSig =
      outPort && !(outPort instanceof Fault) ? `port:${outPort.key}` : `raw:${edge.sourceHandle ?? ''}`;
    dst.incomingSig.push(`${slotSig}<=${edge.source}@${srcSig}`);

    if (!src || dst.fault) continue;
    if (input instanceof Fault) {
      dst.fault = input;
      continue;
    }
    let from: PortSpec | undefined;
    if (!src.shape.fault) {
      if (outPort instanceof Fault) {
        dst.fault = outPort;
        continue;
      }
      from = outPort;
    }
    const targetType = input.kind === 'fixed' ? input.port.type : input.type;
    if (from && !typesMatch(from.type, targetType)) {
      dst.fault = new Fault('port.type_mismatch', `类型不匹配：${from.type} 不能连到 ${targetType}`);
      continue;
    }
    const wire: WireRef = { edge, from };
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
  for (const plan of plans.values()) {
    plan.numbered.sort((a, b) => a.index - b.index);
    plan.incomingSig.sort();
  }
  return plans;
}

// Topological node order when acyclic; any remaining cycle nodes are appended so analysis always terminates.
function evaluationOrder(plans: Map<string, LevelPlan>, edges: readonly EdgeRecord[]): { order: string[]; cyclic: Set<string> } {
  const pending = new Map<string, number>();
  const after = new Map<string, string[]>();
  for (const id of plans.keys()) {
    pending.set(id, 0);
    after.set(id, []);
  }
  for (const edge of edges) {
    if (!pending.has(edge.source) || !pending.has(edge.target)) continue;
    pending.set(edge.target, (pending.get(edge.target) ?? 0) + 1);
    after.get(edge.source)?.push(edge.target);
  }
  const ready = [...plans.keys()].filter((id) => pending.get(id) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift() as string;
    order.push(id);
    for (const next of after.get(id) ?? []) {
      const left = (pending.get(next) ?? 0) - 1;
      pending.set(next, left);
      if (left === 0) ready.push(next);
    }
  }
  const cyclic = new Set<string>();
  for (const id of plans.keys()) {
    if (!order.includes(id)) {
      cyclic.add(id);
      order.push(id);
    }
  }
  return { order, cyclic };
}

function isExecutableRole(kind: KindSpec | undefined, mode: RunMode, depth: number): boolean {
  if (kind?.role === 'testInput') return mode === 'test' && depth === 0;
  return true;
}

function analyzeLevel(
  baseGraph: GraphRecord | undefined,
  nextGraph: GraphRecord,
  baseHost: Host,
  nextHost: Host,
  path: readonly string[],
  modules: readonly string[],
  mode: RunMode,
  dirtyEntries: ReadonlySet<string>,
  out: DirtyPlan,
  forceDirtyIds?: ReadonlySet<string>,
): LevelDirty {
  const nextPlans = planInTree(nextGraph, nextHost, modules);
  const basePlans = baseGraph ? planInTree(baseGraph, baseHost, modules) : undefined;
  const { order, cyclic } = evaluationOrder(nextPlans, nextGraph.edges);

  const dirtyLocalNodes = new Set<string>();
  const dirtyLocalPorts = new Set<string>();

  const isSourceDirty = (wire: WireRef): boolean => {
    const srcPlan = nextPlans.get(wire.edge.source);
    if (!srcPlan) return true;
    if (wire.from) {
      if (dirtyLocalPorts.has(`${wire.edge.source}:${wire.from.key}`)) return true;
      const role = srcPlan.kind?.role;
      if (role === 'block' || role === 'load') return false;
    }
    return dirtyLocalNodes.has(wire.edge.source);
  };

  const markNode = (plan: LevelPlan) => {
    const id = plan.node.id;
    const full = keyOf(path, id);
    dirtyLocalNodes.add(id);
    out.nodes.add(full);
    for (const port of plan.shape.ports.outputs) {
      dirtyLocalPorts.add(`${id}:${port.key}`);
      out.ports.add(`${full}:${port.key}`);
    }
  };

  for (const id of order) {
    const plan = nextPlans.get(id);
    if (!plan) continue;
    const { kind } = plan;
    if (!isExecutableRole(kind, mode, path.length)) continue;
    // Top-level test inputs are checked before level analysis and have no outgoing edges.
    if (kind?.role === 'testInput') continue;

    if (cyclic.has(id)) {
      markNode(plan);
      if (kind?.role === 'block' && plan.shape.block) {
        const childModules = plan.shape.block.modulePath ? [...modules, plan.shape.block.modulePath] : modules;
        markAllInLevel(plan.shape.block.graph, nextHost, [...path, id], childModules, mode, out);
      }
      continue;
    }

    const prev = basePlans?.get(id);
    const full = keyOf(path, id);
    const forced = path.length === 0 && Boolean(forceDirtyIds?.has(id));

    if (kind?.role === 'trigger') {
      if (forced || !prev || prev.kind?.role !== 'trigger') markNode(plan);
      continue;
    }

    if (kind?.role === 'boundaryIn') {
      const changed =
        dirtyEntries.has(id) ||
        !prev ||
        prev.kind?.role !== 'boundaryIn' ||
        portTypeOf(prev.node.data ?? {}) !== portTypeOf(plan.node.data ?? {});
      if (changed) markNode(plan);
      continue;
    }

    if (kind?.role === 'load') {
      const nextData = plan.node.data ?? {};
      const nextFile = typeof nextData.file === 'string' ? nextData.file : '';
      const nextKeys = loadKeys(nextData);
      const prevData = prev?.node.data ?? {};
      const prevFile = typeof prevData.file === 'string' ? prevData.file : '';
      if (!prev || prev.kind?.role !== 'load' || prevFile !== nextFile) {
        markNode(plan);
        continue;
      }
      const prevKeys = loadKeys(prevData);
      const prevById = new Map(prevKeys.map((k) => [k.id, k.key] as const));
      let anyKeyChanged = prevKeys.length !== nextKeys.length;
      for (let i = 0; i < nextKeys.length; i += 1) {
        const item = nextKeys[i];
        if (prevById.get(item.id) !== item.key) {
          dirtyLocalPorts.add(`${id}:${item.id}`);
          out.ports.add(`${full}:${item.id}`);
          anyKeyChanged = true;
        } else if (prevKeys[i]?.id !== item.id) {
          anyKeyChanged = true;
        }
      }
      if (anyKeyChanged) {
        dirtyLocalNodes.add(id);
        out.nodes.add(full);
      }
      continue;
    }

    if (kind?.role === 'block') {
      const block = plan.shape.block;
      const childModules = block?.modulePath ? [...modules, block.modulePath] : modules;
      if (plan.fault || !block) {
        markNode(plan);
        if (block) markAllInLevel(block.graph, nextHost, [...path, id], childModules, mode, out);
        continue;
      }

      const nextRunnable = plan.shape.ports.inputs.every((p) => plan.fixed.has(p.handle));
      const prevBlock = prev?.shape.block;
      const sameTarget =
        prev !== undefined &&
        prev.node.type === plan.node.type &&
        !prev.fault &&
        prevBlock !== undefined &&
        (plan.node.type !== 'graphRef' || prevBlock.modulePath === block.modulePath);
      const prevRunnable =
        sameTarget && prev!.shape.ports.inputs.every((p) => prev!.fixed.has(p.handle));

      if (!nextRunnable) {
        // When a block loses a required input wire, its previously settled inner nodes and outputs are no longer valid.
        if (!sameTarget || prevRunnable) {
          markNode(plan);
          markAllInLevel(block.graph, nextHost, [...path, id], childModules, mode, out);
        }
        continue;
      }

      const baseInner = sameTarget && prevRunnable ? prevBlock!.graph : undefined;
      const innerDirtyEntries = new Set<string>();
      for (const port of plan.shape.ports.inputs) {
        const nextWire = plan.fixed.get(port.handle)!;
        const prevWire = baseInner ? prev!.fixed.get(port.handle) : undefined;
        if (!prevWire || !sameWireSource(prevWire, nextWire) || isSourceDirty(nextWire)) {
          innerDirtyEntries.add(port.key);
        }
      }

      const inner = analyzeLevel(
        baseInner,
        block.graph,
        baseHost,
        nextHost,
        [...path, id],
        childModules,
        mode,
        innerDirtyEntries,
        out,
      );

      for (const port of plan.shape.ports.outputs) {
        if (inner.dirtyLocalNodes.has(port.key)) {
          dirtyLocalPorts.add(`${id}:${port.key}`);
          out.ports.add(`${full}:${port.key}`);
        }
      }
      if (inner.hasDirty) {
        dirtyLocalNodes.add(id);
        out.nodes.add(full);
      }
      continue;
    }

    const upstreamDirty =
      [...plan.fixed.values()].some(isSourceDirty) || plan.numbered.some(({ wire }) => isSourceDirty(wire));
    const selfDirty =
      forced ||
      !prev ||
      !sameNodeConfig(prev.node, plan.node, kind) ||
      (prev.fault?.code ?? null) !== (plan.fault?.code ?? null) ||
      !sameStrings(prev.incomingSig, plan.incomingSig);

    if (selfDirty || upstreamDirty) markNode(plan);
  }

  let deletedExecutable = false;
  if (basePlans) {
    for (const [baseId, basePlan] of basePlans) {
      if (!isExecutableRole(basePlan.kind, mode, path.length)) continue;
      if (!nextPlans.has(baseId)) {
        deletedExecutable = true;
        break;
      }
    }
  }

  return {
    dirtyLocalNodes,
    hasDirty: dirtyLocalNodes.size > 0 || deletedExecutable,
  };
}

function markAllInLevel(
  graph: GraphRecord,
  host: Host,
  path: readonly string[],
  modules: readonly string[],
  mode: RunMode,
  out: DirtyPlan,
): void {
  for (const node of graph.nodes) {
    const kind = kindOf(host.kinds, node.type);
    if (!isExecutableRole(kind, mode, path.length)) continue;
    const full = keyOf(path, node.id);
    out.nodes.add(full);
    const shape = shapeOf(node, host, modules);
    for (const port of shape.ports.outputs) out.ports.add(`${full}:${port.key}`);
    if (kind?.role === 'block' && shape.block) {
      const childModules = shape.block.modulePath ? [...modules, shape.block.modulePath] : modules;
      markAllInLevel(shape.block.graph, host, [...path, node.id], childModules, mode, out);
    }
  }
}

function sameWireSource(a: WireRef, b: WireRef): boolean {
  if (a.edge.source !== b.edge.source) return false;
  const aKey = a.from ? `port:${a.from.key}` : `raw:${a.edge.sourceHandle ?? ''}`;
  const bKey = b.from ? `port:${b.from.key}` : `raw:${b.edge.sourceHandle ?? ''}`;
  return aKey === bKey;
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

// Compares only the node fields that participate in computation. Layout positions, labels, input reset defaults,
// preview display format, and notes do not invalidate results.
export function sameNodeConfig(a: NodeRecord, b: NodeRecord, kind: KindSpec | undefined): boolean {
  if (a.type !== b.type) return false;
  const da = a.data ?? {};
  const db = b.data ?? {};
  switch (kind?.role) {
    case 'trigger':
      return true;
    case 'triggerExit':
      return Boolean(da.onlyTruthy) === Boolean(db.onlyTruthy);
    case 'preview':
      return true;
    case 'boundaryIn':
    case 'boundaryOut':
      return portTypeOf(da) === portTypeOf(db);
    case 'testInput':
      return (
        numberOf(da, 'value', 0) === numberOf(db, 'value', 0) &&
        (typeof da.port === 'string' ? da.port : '') === (typeof db.port === 'string' ? db.port : '')
      );
    case 'block':
      if (a.type === 'cluster') return isGraphRecord(da.graph) === isGraphRecord(db.graph);
      return (typeof da.path === 'string' ? da.path : '') === (typeof db.path === 'string' ? db.path : '');
    case 'load':
      return (
        (typeof da.file === 'string' ? da.file : '') === (typeof db.file === 'string' ? db.file : '') &&
        deepEqualData(loadKeys(da), loadKeys(db))
      );
    default:
      if (a.type === 'calcNumber') return numberOf(da, 'value', 0) === numberOf(db, 'value', 0);
      if (a.type === 'calcText') {
        return (typeof da.value === 'string' ? da.value : '') === (typeof db.value === 'string' ? db.value : '');
      }
      return sameComputeData(da, db);
  }
}

function sameComputeData(a: Data, b: Data): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete('label');
  keys.delete('note');
  for (const key of keys) {
    if (!deepEqualData(a[key], b[key])) return false;
  }
  return true;
}

function deepEqualData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => deepEqualData(item, b[i]));
  }
  if (typeof a === 'object') {
    if (Array.isArray(b)) return false;
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
    const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => Object.hasOwn(objB, k) && deepEqualData(objA[k], objB[k]));
  }
  return false;
}
