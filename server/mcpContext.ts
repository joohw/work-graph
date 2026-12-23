import path from 'node:path';
import {
  FORMAT_NAME,
  FORMAT_VERSION,
  Fault,
  applyCommand,
  contextFor,
  keyOf,
  kindOf,
  readGraph as parseGraphDocument,
  shapeOf,
  type Command,
  type EdgeRecord,
  type FaultInfo,
  type GraphRecord,
  type Host,
  type NodeRecord,
  type RunManager,
  type RunMode,
  type RunRecord,
  type Value,
} from '../engine';
import { isGraphRecord } from '../engine/blocks';
import { layeredLayout } from '../engine/layout';
import { inputOf } from '../engine/ports';
import type { ProjectKindRegistry } from './kinds';
import {
  assertProjectWritable,
  listGraphFiles,
  projectDir,
  readGraph,
  readLayout,
  saveGraph,
} from './project';
import type { ProjectRuntime, ProjectRuntimeManager } from './runtime';

export interface McpDeps {
  runs: RunManager;
  host: Host;
  projectKinds: ProjectKindRegistry;
  reloadKinds: () => Promise<unknown>;
  runtimes?: ProjectRuntimeManager;
}

export interface McpCallContext {
  projectId?: string;
}

export interface ResolvedTarget {
  projectId?: string;
  dir: string;
  getHost: () => Host;
  runs: RunManager;
  projectKinds: ProjectKindRegistry;
  reloadKinds: () => Promise<unknown>;
  runtime?: ProjectRuntime;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, deps: McpDeps, ctx: McpCallContext) => Promise<unknown> | unknown;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function faultInfoOf(err: unknown): FaultInfo {
  if (err instanceof Fault) {
    return {
      code: err.code,
      message: err.message,
      ...(err.line !== undefined ? { line: err.line } : {}),
    };
  }
  return {
    code: 'mcp.error',
    message: err instanceof Error ? err.message : String(err),
  };
}

export function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== 'string' || !val.trim()) {
    throw new Fault('mcp.invalid_params', `参数 ${key} 必须是非空字符串`);
  }
  return val.trim();
}

export function optionalScope(args: Record<string, unknown>): string[] | undefined {
  if (args.scope === undefined) return undefined;
  if (!Array.isArray(args.scope) || !args.scope.every((s) => typeof s === 'string')) {
    throw new Fault('mcp.invalid_params', 'scope 必须是字符串数组');
  }
  return args.scope;
}

export function requireOpenProject(): string {
  const dir = projectDir();
  if (!dir) throw new Fault('project.not_open', '当前没有打开项目文件夹');
  return dir;
}

export async function resolveTarget(
  args: Record<string, unknown>,
  deps: McpDeps,
  ctx: McpCallContext,
  options: { writable?: boolean; reloadKinds?: boolean } = {},
): Promise<ResolvedTarget> {
  const pid = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : ctx.projectId;
  if (pid) {
    if (!deps.runtimes) {
      throw new Fault('mcp.unsupported', '当前 MCP 服务未挂载多项目运行时，无法按 projectId 操作');
    }
    const runtime = deps.runtimes.forProject(pid);
    if (options.reloadKinds) await runtime.reloadKinds();
    return {
      projectId: pid,
      dir: runtime.repoDir!,
      getHost: () => runtime.host(),
      runs: runtime.runManager,
      projectKinds: runtime.kindsRegistry(),
      reloadKinds: () => runtime.reloadKinds(),
      runtime,
    };
  }
  const dir = requireOpenProject();
  if (options.writable) assertProjectWritable(dir);
  if (options.reloadKinds) await deps.reloadKinds();
  return {
    dir,
    getHost: () => deps.host,
    runs: deps.runs,
    projectKinds: deps.projectKinds,
    reloadKinds: deps.reloadKinds,
  };
}

export function loadValidatedGraph(
  dir: string,
  graphPath: string,
): { rawDoc: Record<string, unknown>; graph: GraphRecord } {
  let raw: unknown;
  try {
    raw = readGraph(graphPath, dir);
  } catch (err) {
    throw new Fault('graph.not_found', err instanceof Error ? err.message : String(err));
  }
  const parsed = parseGraphDocument(raw);
  if (parsed instanceof Fault) throw parsed;
  const rawObj = isPlainObject(raw) ? raw : {};
  return { rawDoc: rawObj, graph: parsed };
}

function updatedLayoutFor(
  dir: string,
  graphPath: string,
  graph: GraphRecord,
  positionPatch?: Record<string, { x: number; y: number }>,
  removedIds?: readonly string[],
): unknown | undefined {
  const existing = readLayout(graphPath, dir);
  const rawObj = isPlainObject(existing) ? existing : null;
  const existingPositions = isPlainObject(rawObj?.positions)
    ? ({ ...rawObj.positions } as Record<string, { x: number; y: number }>)
    : null;
  const nextPositions: Record<string, { x: number; y: number }> | null = existingPositions
    ? existingPositions
    : positionPatch
      ? {}
      : null;
  if (!nextPositions) return undefined;

  if (existingPositions === null) {
    for (const node of graph.nodes) {
      if (node.position) nextPositions[node.id] = node.position;
    }
  }
  if (positionPatch) {
    for (const [id, pt] of Object.entries(positionPatch)) {
      nextPositions[id] = pt;
    }
  }
  if (removedIds) {
    for (const id of removedIds) delete nextPositions[id];
  }
  return {
    format: typeof rawObj?.format === 'string' ? rawObj.format : 'work-graph-layout',
    version: typeof rawObj?.version === 'number' ? rawObj.version : 1,
    positions: nextPositions,
    ...(isPlainObject(rawObj?.heights) ? { heights: rawObj.heights } : {}),
  };
}

export function computeAutoPositions(graph: GraphRecord): Record<string, { x: number; y: number }> {
  const positions = layeredLayout(
    graph.nodes.map((node, index) => ({
      id: node.id,
      x: node.position?.x ?? 60 + index * 320,
      y: node.position?.y ?? 60,
      width: 240,
      height: 160,
    })),
    graph.edges.map((edge) => ({ source: edge.source, target: edge.target })),
  );
  const out: Record<string, { x: number; y: number }> = {};
  for (const [id, pt] of positions) out[id] = pt;
  return out;
}

export function saveCommandGraph(
  target: ResolvedTarget,
  graphPath: string,
  rawDoc: Record<string, unknown>,
  nextGraph: GraphRecord,
  layoutOptions?: {
    positionPatch?: Record<string, { x: number; y: number }>;
    removedIds?: readonly string[];
    autoArrange?: boolean;
  },
): void {
  const patch = layoutOptions?.autoArrange ? computeAutoPositions(nextGraph) : layoutOptions?.positionPatch;
  const arrangedNodes = layoutOptions?.autoArrange
    ? nextGraph.nodes.map((n) => ({ ...n, position: patch![n.id] ?? n.position }))
    : nextGraph.nodes;
  const nextDoc: Record<string, unknown> = {
    format: typeof rawDoc.format === 'string' ? rawDoc.format : FORMAT_NAME,
    version: typeof rawDoc.version === 'number' ? rawDoc.version : FORMAT_VERSION,
    ...rawDoc,
    nodes: arrangedNodes,
    edges: nextGraph.edges,
  };
  const nextLayout = updatedLayoutFor(
    target.dir,
    graphPath,
    { nodes: arrangedNodes, edges: nextGraph.edges },
    patch,
    layoutOptions?.removedIds,
  );
  saveGraph(graphPath, nextDoc, nextLayout, target.dir);
}

export function runCommandOnFile(
  target: ResolvedTarget,
  graphPath: string,
  command: Command,
  layoutOptions?: {
    positionPatch?: Record<string, { x: number; y: number }>;
    removedIds?: readonly string[];
    autoArrange?: boolean;
  },
): { result: Record<string, unknown>; graph: GraphRecord } {
  const { rawDoc, graph } = loadValidatedGraph(target.dir, graphPath);
  const applied = applyCommand(graph, command, { host: target.getHost(), modules: listGraphFiles(target.dir) });
  if (applied instanceof Fault) throw applied;
  const resolvedPatch =
    !layoutOptions?.autoArrange && command.name === 'node.add' && typeof applied.result.id === 'string'
      ? { [applied.result.id]: command.payload.position }
      : layoutOptions?.positionPatch;
  saveCommandGraph(target, graphPath, rawDoc, applied.graph, {
    ...(resolvedPatch ? { positionPatch: resolvedPatch } : {}),
    ...(layoutOptions?.removedIds ? { removedIds: layoutOptions.removedIds } : {}),
    ...(layoutOptions?.autoArrange ? { autoArrange: true } : {}),
  });
  return { result: applied.result, graph: applied.graph };
}

export function graphLevelAtScope(graph: GraphRecord, scope: readonly string[] = []): GraphRecord {
  let current = graph;
  for (const clusterId of scope) {
    const cluster = current.nodes.find((n) => n.id === clusterId && n.type === 'cluster' && isGraphRecord(n.data?.graph));
    if (!cluster) throw new Fault('node.not_found', `没有集群：${clusterId}`);
    current = cluster.data!.graph as GraphRecord;
  }
  return current;
}

export function findNodeInGraph(graph: GraphRecord, id: string, scope: readonly string[] = []): NodeRecord | undefined {
  return graphLevelAtScope(graph, scope).nodes.find((n) => n.id === id);
}

export function summarizeRun(run: RunRecord, keys?: readonly string[]) {
  const allNodes = run.report?.nodes ?? {};
  let nodes = allNodes;
  if (keys && keys.length > 0) {
    nodes = {};
    for (const k of keys) {
      if (Object.hasOwn(allNodes, k)) nodes[k] = allNodes[k];
    }
  }
  return {
    runId: run.id,
    mode: run.mode,
    status: run.status,
    ...(run.baseRunId ? { baseRunId: run.baseRunId } : {}),
    ...(run.kinds ? { kinds: run.kinds } : {}),
    ...(run.error ? { error: run.error } : {}),
    nodes,
    ports: run.report?.ports ?? {},
  };
}

async function resolveRunIdOption(
  runs: RunManager,
  rawId: string,
  graphPath: string,
  mode?: RunMode,
): Promise<string> {
  if (rawId !== 'latest') return rawId;
  const list = await runs.list();
  const match =
    list.find(
      (item) =>
        (!item.graphPath || item.graphPath === graphPath) && (!mode || item.mode === mode),
    ) ?? list.find((item) => !mode || item.mode === mode);
  if (!match) {
    throw new Fault('run.not_found', `没有可复用的历史运行记录（graph=${graphPath}）`);
  }
  return match.id;
}

export async function runGraphTarget(args: Record<string, unknown>, mode: RunMode, deps: McpDeps, ctx: McpCallContext) {
  const target = await resolveTarget(args, deps, ctx, { reloadKinds: true });
  const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
  let graph: GraphRecord;
  if (args.graph !== undefined) {
    const g = args.graph as { nodes?: unknown; edges?: unknown };
    if (!isPlainObject(args.graph) || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
      throw new Fault('document.invalid', 'graph 必须包含 nodes 和 edges 数组');
    }
    graph = { nodes: g.nodes as NodeRecord[], edges: g.edges as EdgeRecord[] };
  } else {
    graph = loadValidatedGraph(target.dir, graphPath).graph;
  }
  let baseRunId: string | undefined;
  if (args.reuseLatest === true) {
    baseRunId = await resolveRunIdOption(target.runs, 'latest', graphPath, mode);
  } else if (typeof args.baseRunId === 'string' && args.baseRunId.trim()) {
    baseRunId = await resolveRunIdOption(target.runs, args.baseRunId.trim(), graphPath, mode);
  }
  const started = await target.runs.start(mode, graph, {
    host: target.getHost(),
    graphPath,
    ...(baseRunId ? { baseRunId } : {}),
  });
  target.runtime?.notifyRunStarted(started);
  const done = await target.runs.wait(started.id);
  if (!done) throw new Fault('run.not_found', `运行记录丢失：${started.id}`);
  return summarizeRun(done);
}

function resolveIncomingInputsFromRun(
  level: GraphRecord,
  node: NodeRecord,
  scope: readonly string[],
  host: Host,
  run: RunRecord,
): Value[] {
  const report = run.report;
  if (!report) {
    throw new Fault('run.missing_input', `历史运行 ${run.id} 没有节点结果报告`);
  }
  const shape = shapeOf(node, host, []);
  const incoming = level.edges.filter((edge) => edge.target === node.id);
  const fixedValues = new Map<string, Value>();
  const numberedValues: Array<{ index: number; value: Value }> = [];

  const readSourceValue = (edge: EdgeRecord): Value => {
    const srcKey = keyOf(scope, edge.source);
    const portKey = edge.sourceHandle ? `${srcKey}:${edge.sourceHandle}` : undefined;
    const portRes = portKey ? report.ports[portKey] : undefined;
    const nodeRes = report.nodes[srcKey];
    const picked = portRes ?? nodeRes;
    if (!picked || picked.state !== 'done' || picked.value === undefined) {
      throw new Fault(
        'run.missing_input',
        `无法从运行 ${run.id} 读取上游节点 ${srcKey} 的输出（state=${picked?.state ?? 'missing'}）`,
      );
    }
    return picked.value;
  };

  for (const edge of incoming) {
    const parsed = inputOf(shape.ports, edge.targetHandle);
    if (parsed instanceof Fault) {
      throw parsed;
    }
    const val = readSourceValue(edge);
    if (parsed.kind === 'numbered') {
      numberedValues.push({ index: parsed.index, value: val });
    } else {
      fixedValues.set(parsed.port.handle, val);
    }
  }

  numberedValues.sort((a, b) => a.index - b.index);
  const ordered: Value[] = [];
  for (const port of shape.ports.inputs) {
    if (fixedValues.has(port.handle)) {
      ordered.push(fixedValues.get(port.handle)!);
    }
  }
  for (const item of numberedValues) {
    ordered.push(item.value);
  }
  return ordered;
}

export async function runSingleNodeTarget(args: Record<string, unknown>, deps: McpDeps, ctx: McpCallContext) {
  const target = await resolveTarget(args, deps, ctx, { reloadKinds: true });
  const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
  const scope = optionalScope(args) ?? [];
  const host = target.getHost();

  const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined;
  const explicitKind = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim() : undefined;
  if (!nodeId && !explicitKind) {
    throw new Fault('mcp.invalid_params', 'run.node 需要提供 nodeId 或 kind');
  }

  let level: GraphRecord | undefined;
  let existingNode: NodeRecord | undefined;
  if (nodeId) {
    const { graph } = loadValidatedGraph(target.dir, graphPath);
    level = graphLevelAtScope(graph, scope);
    existingNode = level.nodes.find((n) => n.id === nodeId);
    if (!existingNode) {
      throw new Fault('node.not_found', `节点不存在：${nodeId}`);
    }
  }

  const kindType = explicitKind ?? existingNode!.type;
  const spec = kindOf(host.kinds, kindType);
  if (!spec) {
    throw new Fault('node.unknown_kind', `未知的节点类型：${kindType}`);
  }
  if (!spec.compute) {
    throw new Fault('kind.no_compute', `节点类型 ${kindType} 没有可执行 compute 函数`);
  }

  const dataPatch = isPlainObject(args.data) ? args.data : undefined;
  const data = {
    ...spec.defaultData,
    ...(existingNode?.data ?? {}),
    ...(dataPatch ?? {}),
  };

  let fromRunId: string | undefined;
  let inputs: Value[];
  if (args.inputs !== undefined) {
    if (!Array.isArray(args.inputs)) {
      throw new Fault('mcp.invalid_params', 'inputs 必须是数组');
    }
    inputs = args.inputs as Value[];
  } else if (typeof args.fromRunId === 'string' && args.fromRunId.trim()) {
    if (!existingNode || !level) {
      throw new Fault('mcp.invalid_params', '使用 fromRunId 自动读取上游输入时必须提供 nodeId');
    }
    const resolvedId = await resolveRunIdOption(target.runs, args.fromRunId.trim(), graphPath);
    const prevRun = await target.runs.get(resolvedId);
    if (!prevRun) {
      throw new Fault('run.not_found', `不存在运行：${resolvedId}`);
    }
    fromRunId = prevRun.id;
    inputs = resolveIncomingInputsFromRun(level, existingNode, scope, host, prevRun);
  } else {
    inputs = [];
  }

  const execCtx = contextFor(host, undefined, {
    ...(target.runtime ? { connector: target.runtime.connector, isolation: target.runtime.isolation() } : {}),
  });

  const t0 = performance.now();
  try {
    const value = await spec.compute(data, inputs, execCtx);
    return {
      ...(nodeId ? { nodeId } : {}),
      kind: kindType,
      ...(fromRunId ? { fromRunId } : {}),
      inputs,
      status: 'done',
      value,
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  } catch (err) {
    return {
      ...(nodeId ? { nodeId } : {}),
      kind: kindType,
      ...(fromRunId ? { fromRunId } : {}),
      inputs,
      status: 'failed',
      error: faultInfoOf(err),
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
    };
  }
}

export function kindDirForName(projectPath: string, name: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!clean) throw new Fault('kind.invalid', 'kind 目录名无效');
  const full = path.resolve(projectPath, 'kinds', clean);
  const base = path.resolve(projectPath, 'kinds');
  if (!full.startsWith(base + path.sep)) throw new Fault('kind.invalid', 'kind 目录路径非法');
  return full;
}
