import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  FORMAT_NAME,
  FORMAT_VERSION,
  Fault,
  applyCommand,
  readGraph as parseGraphDocument,
  type Command,
  type EdgeRecord,
  type FaultInfo,
  type GraphRecord,
  type Host,
  type NodeRecord,
  type RunManager,
  type RunMode,
  type RunRecord,
} from '../engine';
import { isGraphRecord } from '../engine/blocks';
import type { ProjectKindRegistry } from './kinds';
import { serializeKind } from './kinds';
import {
  announceProjectChange,
  listGraphFiles,
  openProject,
  projectDir,
  projectState,
  readGraph,
  readLayout,
  saveGraph,
} from './project';

const MCP_PROTOCOL_VERSION = '2025-03-26';

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export interface McpDeps {
  runs: RunManager;
  host: Host;
  projectKinds: ProjectKindRegistry;
  reloadKinds: () => Promise<unknown>;
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, deps: McpDeps) => Promise<unknown> | unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function faultInfoOf(err: unknown): FaultInfo {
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

function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== 'string' || !val.trim()) {
    throw new Fault('mcp.invalid_params', `参数 ${key} 必须是非空字符串`);
  }
  return val.trim();
}

function optionalScope(args: Record<string, unknown>): string[] | undefined {
  if (args.scope === undefined) return undefined;
  if (!Array.isArray(args.scope) || !args.scope.every((s) => typeof s === 'string')) {
    throw new Fault('mcp.invalid_params', 'scope 必须是字符串数组');
  }
  return args.scope;
}

function requireOpenProject(): string {
  const dir = projectDir();
  if (!dir) throw new Fault('project.not_open', '当前没有打开项目文件夹');
  return dir;
}

function loadValidatedGraph(graphPath: string): { rawDoc: Record<string, unknown>; graph: GraphRecord } {
  requireOpenProject();
  let raw: unknown;
  try {
    raw = readGraph(graphPath);
  } catch (err) {
    throw new Fault('graph.not_found', err instanceof Error ? err.message : String(err));
  }
  const parsed = parseGraphDocument(raw);
  if (parsed instanceof Fault) throw parsed;
  const rawObj = isPlainObject(raw) ? raw : {};
  return { rawDoc: rawObj, graph: parsed };
}

function saveCommandGraph(graphPath: string, rawDoc: Record<string, unknown>, nextGraph: GraphRecord): void {
  const nextDoc: Record<string, unknown> = {
    format: typeof rawDoc.format === 'string' ? rawDoc.format : FORMAT_NAME,
    version: typeof rawDoc.version === 'number' ? rawDoc.version : FORMAT_VERSION,
    ...rawDoc,
    nodes: nextGraph.nodes,
    edges: nextGraph.edges,
  };
  saveGraph(graphPath, nextDoc);
  announceProjectChange(graphPath);
}

function runCommandOnFile(
  graphPath: string,
  command: Command,
  host: Host,
): { result: Record<string, unknown>; graph: GraphRecord } {
  const { rawDoc, graph } = loadValidatedGraph(graphPath);
  const applied = applyCommand(graph, command, { host, modules: listGraphFiles() });
  if (applied instanceof Fault) throw applied;
  saveCommandGraph(graphPath, rawDoc, applied.graph);
  return { result: applied.result, graph: applied.graph };
}

function findNodeInGraph(graph: GraphRecord, id: string, scope: readonly string[] = []): NodeRecord | undefined {
  let current = graph;
  for (const clusterId of scope) {
    const cluster = current.nodes.find((n) => n.id === clusterId && n.type === 'cluster' && isGraphRecord(n.data?.graph));
    if (!cluster) throw new Fault('node.not_found', `没有集群：${clusterId}`);
    current = cluster.data!.graph as GraphRecord;
  }
  return current.nodes.find((n) => n.id === id);
}

function summarizeRun(run: RunRecord, keys?: readonly string[]) {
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
    ...(run.kinds ? { kinds: run.kinds } : {}),
    ...(run.error ? { error: run.error } : {}),
    nodes,
    ports: run.report?.ports ?? {},
  };
}

async function runGraphTarget(args: Record<string, unknown>, mode: RunMode, deps: McpDeps) {
  let graph: GraphRecord;
  if (args.graph !== undefined) {
    const g = args.graph as { nodes?: unknown; edges?: unknown };
    if (!isPlainObject(args.graph) || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
      throw new Fault('document.invalid', 'graph 必须包含 nodes 和 edges 数组');
    }
    graph = { nodes: g.nodes as NodeRecord[], edges: g.edges as EdgeRecord[] };
  } else {
    const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
    graph = loadValidatedGraph(graphPath).graph;
  }
  const started = await deps.runs.start(mode, graph);
  const done = await deps.runs.wait(started.id);
  if (!done) throw new Fault('run.not_found', `运行记录丢失：${started.id}`);
  return summarizeRun(done);
}

function kindDirForName(projectPath: string, name: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!clean) throw new Fault('kind.invalid', 'kind 目录名无效');
  const full = path.resolve(projectPath, 'kinds', clean);
  const base = path.resolve(projectPath, 'kinds');
  if (!full.startsWith(base + path.sep)) throw new Fault('kind.invalid', 'kind 目录路径非法');
  return full;
}

const TOOLS: McpToolDef[] = [
  {
    name: 'project.state',
    description: '获取当前打开的 work-graph 项目路径、usecase 与图文件列表',
    inputSchema: { type: 'object', properties: {} },
    handler: () => projectState(),
  },
  {
    name: 'project.open',
    description: '打开本地 work-graph 项目文件夹并加载其 kinds',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '项目目录绝对路径' } },
      required: ['path'],
    },
    handler: async (args, deps) => {
      const state = openProject(requireString(args, 'path'));
      await deps.reloadKinds();
      return state;
    },
  },
  {
    name: 'graph.open',
    description: '列出项目图文件，或读取指定 .wg.json 图文档内容',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '相对项目根目录的图文件路径，如 main.wg.json；省略则返回图列表' } },
    },
    handler: (args) => {
      requireOpenProject();
      const graphPath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!graphPath) return { graphs: listGraphFiles() };
      return { path: graphPath, document: readGraph(graphPath), layout: readLayout(graphPath) };
    },
  },
  {
    name: 'graph.save',
    description: '校验并保存 .wg.json 图文档（可选同时保存 layout）',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        document: { type: 'object' },
        layout: { type: 'object' },
      },
      required: ['path', 'document'],
    },
    handler: (args) => {
      requireOpenProject();
      const graphPath = requireString(args, 'path');
      const parsed = parseGraphDocument(args.document);
      if (parsed instanceof Fault) throw parsed;
      saveGraph(graphPath, args.document, args.layout);
      announceProjectChange(graphPath);
      return { saved: true, path: graphPath };
    },
  },
  {
    name: 'node.get',
    description: '读取指定节点的数据与上下游连线',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        id: { type: 'string', description: '节点 ID' },
        scope: { type: 'array', items: { type: 'string' }, description: '可选集群路径' },
      },
      required: ['id'],
    },
    handler: (args) => {
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const id = requireString(args, 'id');
      const scope = optionalScope(args) ?? [];
      const { graph } = loadValidatedGraph(graphPath);
      const node = findNodeInGraph(graph, id, scope);
      if (!node) throw new Fault('node.not_found', `节点不存在：${id}`);
      return { path: graphPath, node };
    },
  },
  {
    name: 'node.add',
    description: '向图中添加一个指定 kind 的节点',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        kind: { type: 'string', description: '节点 kind type' },
        position: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' } },
        },
        data: { type: 'object', description: '覆盖默认 data 的字段' },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind'],
    },
    handler: (args, deps) => {
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const kind = requireString(args, 'kind');
      const posRaw = isPlainObject(args.position) ? args.position : {};
      const position = {
        x: typeof posRaw.x === 'number' && Number.isFinite(posRaw.x) ? posRaw.x : 100,
        y: typeof posRaw.y === 'number' && Number.isFinite(posRaw.y) ? posRaw.y : 100,
      };
      const data = isPlainObject(args.data) ? args.data : undefined;
      const scope = optionalScope(args);
      const { result, graph } = runCommandOnFile(
        graphPath,
        { name: 'node.add', payload: { kind, position, ...(data ? { data } : {}), ...(scope ? { scope } : {}) } },
        deps.host,
      );
      const id = String(result.id);
      return { path: graphPath, id, node: findNodeInGraph(graph, id, scope ?? []) };
    },
  },
  {
    name: 'node.update',
    description: '浅合并更新指定节点的 data（如 code、timeoutMs、pixels 等）',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        id: { type: 'string' },
        patch: { type: 'object' },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['id', 'patch'],
    },
    handler: (args, deps) => {
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const id = requireString(args, 'id');
      if (!isPlainObject(args.patch)) throw new Fault('mcp.invalid_params', 'patch 必须是 JSON 对象');
      const scope = optionalScope(args);
      const { graph } = runCommandOnFile(
        graphPath,
        { name: 'node.setData', payload: { id, patch: args.patch, ...(scope ? { scope } : {}) } },
        deps.host,
      );
      return { path: graphPath, id, node: findNodeInGraph(graph, id, scope ?? []) };
    },
  },
  {
    name: 'node.remove',
    description: '删除图中指定节点及关联连线',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        ids: { type: 'array', items: { type: 'string' } },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['ids'],
    },
    handler: (args, deps) => {
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      if (!Array.isArray(args.ids) || !args.ids.every((x) => typeof x === 'string')) {
        throw new Fault('mcp.invalid_params', 'ids 必须是字符串数组');
      }
      const scope = optionalScope(args);
      runCommandOnFile(
        graphPath,
        { name: 'node.remove', payload: { ids: args.ids, ...(scope ? { scope } : {}) } },
        deps.host,
      );
      return { path: graphPath, removed: args.ids };
    },
  },
  {
    name: 'edge.connect',
    description: '连接两个节点端口（自动校验类型匹配、占用和环）',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        source: { type: 'string' },
        sourceHandle: { type: 'string' },
        target: { type: 'string' },
        targetHandle: { type: 'string' },
        replace: { type: 'boolean' },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['source', 'target'],
    },
    handler: (args, deps) => {
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const source = requireString(args, 'source');
      const target = requireString(args, 'target');
      const scope = optionalScope(args);
      const { result } = runCommandOnFile(
        graphPath,
        {
          name: 'edge.connect',
          payload: {
            source,
            target,
            ...(typeof args.sourceHandle === 'string' ? { sourceHandle: args.sourceHandle } : {}),
            ...(typeof args.targetHandle === 'string' ? { targetHandle: args.targetHandle } : {}),
            ...(typeof args.replace === 'boolean' ? { replace: args.replace } : {}),
            ...(scope ? { scope } : {}),
          },
        },
        deps.host,
      );
      return { path: graphPath, id: result.id };
    },
  },
  {
    name: 'edge.disconnect',
    description: '断开指定连线',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        ids: { type: 'array', items: { type: 'string' } },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['ids'],
    },
    handler: (args, deps) => {
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      if (!Array.isArray(args.ids) || !args.ids.every((x) => typeof x === 'string')) {
        throw new Fault('mcp.invalid_params', 'ids 必须是字符串数组');
      }
      const scope = optionalScope(args);
      runCommandOnFile(
        graphPath,
        { name: 'edge.disconnect', payload: { ids: args.ids, ...(scope ? { scope } : {}) } },
        deps.host,
      );
      return { path: graphPath, disconnected: args.ids };
    },
  },
  {
    name: 'run.play',
    description: '在 play 模式运行整张图并返回结构化节点结果与错误',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        graph: { type: 'object', description: '可选内联图 { nodes, edges }' },
      },
    },
    handler: (args, deps) => runGraphTarget(args, 'play', deps),
  },
  {
    name: 'run.test',
    description: '在 test 模式运行图（用测试输入喂给入口）并返回结构化节点结果与错误',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        graph: { type: 'object', description: '可选内联图 { nodes, edges }' },
      },
    },
    handler: (args, deps) => runGraphTarget(args, 'test', deps),
  },
  {
    name: 'run.report',
    description: '按 runId 查询运行报告（可按节点 key 过滤），保留 code/line/rootCause/blockedBy/inputs',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        keys: { type: 'array', items: { type: 'string' } },
      },
      required: ['runId'],
    },
    handler: async (args, deps) => {
      const runId = requireString(args, 'runId');
      const run = await deps.runs.get(runId);
      if (!run) throw new Fault('run.not_found', `不存在运行：${runId}`);
      const keys = Array.isArray(args.keys) ? args.keys.filter((k): k is string => typeof k === 'string') : undefined;
      return summarizeRun(run, keys);
    },
  },
  {
    name: 'kind.list',
    description: '列出当前项目可用的所有节点种类（系统、usecase、项目自定义 kind 及加载错误）',
    inputSchema: { type: 'object', properties: {} },
    handler: (_args, deps) => {
      const snap = deps.projectKinds.current();
      return {
        kinds: deps.host.kinds.map(serializeKind),
        projectKinds: snap.entries.map((e) => e.info),
        errors: snap.errors,
      };
    },
  },
  {
    name: 'kind.get',
    description: '查看指定 kind 的契约详情；如果是项目内 kind 包，同时返回源码文件',
    inputSchema: {
      type: 'object',
      properties: { type: { type: 'string' } },
      required: ['type'],
    },
    handler: (args, deps) => {
      const type = requireString(args, 'type');
      const spec = deps.host.kinds.find((k) => k.type === type);
      if (!spec) throw new Fault('node.unknown_kind', `未知的节点类型：${type}`);
      const entry = deps.projectKinds.find(type);
      if (!entry) return { spec: serializeKind(spec), builtin: true };
      const readMaybe = (file?: string) => (file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);
      return {
        spec: serializeKind(spec),
        info: entry.info,
        builtin: false,
        files: {
          kindJson: fs.readFileSync(path.join(entry.kindDir, 'kind.json'), 'utf8'),
          compute: readMaybe(entry.computeFile),
          view: readMaybe(entry.viewFile),
          tests: readMaybe(entry.testsFile),
        },
      };
    },
  },
  {
    name: 'kind.create',
    description: '在打开的项目中创建新的 kind 包（kind.json + 可选 compute.ts / view.tsx / tests.json），立即热加载无需重启',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        dir: { type: 'string', description: 'kinds/ 下的目录名，默认同 type' },
        manifest: { type: 'object', description: 'kind.json 内容（若省略 type 会自动填入）' },
        compute: { type: 'string', description: 'compute.ts 源码' },
        view: { type: 'string', description: 'view.tsx 源码' },
        tests: {
          oneOf: [{ type: 'array' }, { type: 'object' }, { type: 'string' }],
          description: 'tests.json 用例数组或 JSON 字符串',
        },
        overwrite: { type: 'boolean', description: '目录已存在时是否允许覆盖，默认 false' },
      },
      required: ['type', 'manifest'],
    },
    handler: async (args, deps) => {
      const dir = requireOpenProject();
      const type = requireString(args, 'type');
      if (!isPlainObject(args.manifest)) throw new Fault('kind.invalid', 'manifest 必须是 JSON 对象');
      const existing = deps.host.kinds.find((k) => k.type === type);
      if (existing && args.overwrite !== true) {
        throw new Fault('kind.conflict', `节点类型已存在：${type}`);
      }
      const kindDir = kindDirForName(dir, typeof args.dir === 'string' && args.dir.trim() ? args.dir : type);
      if (fs.existsSync(kindDir) && args.overwrite !== true) {
        throw new Fault('kind.conflict', `kind 目录已存在：${path.basename(kindDir)}`);
      }
      fs.mkdirSync(kindDir, { recursive: true });
      const manifest: Record<string, unknown> = { ...args.manifest, type };
      fs.writeFileSync(path.join(kindDir, 'kind.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      if (typeof args.compute === 'string') {
        const computeName = typeof manifest.compute === 'string' ? manifest.compute : 'compute.ts';
        fs.writeFileSync(path.join(kindDir, computeName), args.compute, 'utf8');
      }
      if (typeof args.view === 'string') {
        const viewName = typeof manifest.view === 'string' ? manifest.view : 'view.tsx';
        fs.writeFileSync(path.join(kindDir, viewName), args.view, 'utf8');
      }
      if (args.tests !== undefined) {
        const testsName = typeof manifest.tests === 'string' ? manifest.tests : 'tests.json';
        const content = typeof args.tests === 'string' ? args.tests : `${JSON.stringify(args.tests, null, 2)}\n`;
        fs.writeFileSync(path.join(kindDir, testsName), content, 'utf8');
      }
      await deps.reloadKinds();
      announceProjectChange('__kinds__');
      const entry = deps.projectKinds.find(type);
      if (!entry) {
        const err = deps.projectKinds.current().errors.find((e) => e.dir === path.basename(kindDir) || e.type === type);
        if (err) throw new Fault(err.code, err.message, err.line);
        throw new Fault('kind.invalid', `未能加载 kind：${type}`);
      }
      return { info: entry.info, spec: serializeKind(entry.spec) };
    },
  },
  {
    name: 'kind.update',
    description: '更新已有项目 kind 包的 manifest / compute / view / tests，并立即热加载',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        manifest: { type: 'object' },
        compute: { type: 'string' },
        view: { type: 'string' },
        tests: { oneOf: [{ type: 'array' }, { type: 'object' }, { type: 'string' }] },
      },
      required: ['type'],
    },
    handler: async (args, deps) => {
      requireOpenProject();
      const type = requireString(args, 'type');
      const entry = deps.projectKinds.find(type);
      if (!entry) throw new Fault('node.unknown_kind', `项目内不存在可更新的 kind：${type}`);
      const manifestFile = path.join(entry.kindDir, 'kind.json');
      const currentManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
      const nextManifest: Record<string, unknown> = isPlainObject(args.manifest)
        ? { ...currentManifest, ...args.manifest, type }
        : currentManifest;
      if (isPlainObject(args.manifest)) {
        fs.writeFileSync(manifestFile, `${JSON.stringify(nextManifest, null, 2)}\n`, 'utf8');
      }
      if (typeof args.compute === 'string') {
        const target = entry.computeFile ?? path.join(entry.kindDir, typeof nextManifest.compute === 'string' ? nextManifest.compute : 'compute.ts');
        fs.writeFileSync(target, args.compute, 'utf8');
      }
      if (typeof args.view === 'string') {
        const target = entry.viewFile ?? path.join(entry.kindDir, typeof nextManifest.view === 'string' ? nextManifest.view : 'view.tsx');
        fs.writeFileSync(target, args.view, 'utf8');
      }
      if (args.tests !== undefined) {
        const target = entry.testsFile ?? path.join(entry.kindDir, typeof nextManifest.tests === 'string' ? nextManifest.tests : 'tests.json');
        const content = typeof args.tests === 'string' ? args.tests : `${JSON.stringify(args.tests, null, 2)}\n`;
        fs.writeFileSync(target, content, 'utf8');
      }
      await deps.reloadKinds();
      announceProjectChange('__kinds__');
      const updated = deps.projectKinds.find(type);
      if (!updated) {
        const err = deps.projectKinds.current().errors.find((e) => e.dir === entry.info.dir || e.type === type);
        if (err) throw new Fault(err.code, err.message, err.line);
        throw new Fault('kind.invalid', `更新后未能加载 kind：${type}`);
      }
      return { info: updated.info, spec: serializeKind(updated.spec) };
    },
  },
  {
    name: 'kind.delete',
    description: '删除项目内指定 kind 包并立即卸载',
    inputSchema: {
      type: 'object',
      properties: { type: { type: 'string' } },
      required: ['type'],
    },
    handler: async (args, deps) => {
      requireOpenProject();
      const type = requireString(args, 'type');
      const entry = deps.projectKinds.find(type);
      if (!entry) throw new Fault('node.unknown_kind', `项目内不存在 kind：${type}`);
      fs.rmSync(entry.kindDir, { recursive: true, force: true });
      await deps.reloadKinds();
      announceProjectChange('__kinds__');
      return { deleted: true, type };
    },
  },
  {
    name: 'kind.test',
    description: '校验指定 kind 的契约与 view 编译，并在隔离 worker 中运行 compute 单测用例',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        cases: { type: 'array', description: '可选覆盖用例数组，省略则读取 kind 包自带的 tests' },
      },
      required: ['type'],
    },
    handler: (args, deps) => {
      const type = requireString(args, 'type');
      return deps.projectKinds.testKind(type, args.cases);
    },
  },
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t] as const));

export function createMcpHandler(deps: McpDeps) {
  const sessions = new Set<string>();
  const sseStreams = new Set<ServerResponse>();

  const broadcastNotification = (method: string, params: Record<string, unknown> = {}) => {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
    for (const res of sseStreams) {
      res.write(`event: message\ndata: ${payload}\n\n`);
    }
  };

  async function handleRpc(req: JsonRpcRequest): Promise<{ response?: unknown; sessionId?: string }> {
    const hasId = req.id !== undefined && req.id !== null;
    const method = typeof req.method === 'string' ? req.method : '';
    const params = isPlainObject(req.params) ? req.params : {};

    if (!hasId) {
      return {};
    }

    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });
    const rpcErr = (code: number, message: string, data?: unknown) => ({
      jsonrpc: '2.0',
      id: req.id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });

    if (method === 'initialize') {
      const sessionId = randomUUID();
      sessions.add(sessionId);
      return {
        sessionId,
        response: ok({
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'work-graph', version: '0.1.0' },
        }),
      };
    }

    if (method === 'ping') {
      return { response: ok({}) };
    }

    if (method === 'tools/list') {
      return {
        response: ok({
          tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        }),
      };
    }

    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      const tool = TOOL_MAP.get(name);
      if (!tool) {
        return { response: rpcErr(-32602, `未知的 MCP 工具：${name}`) };
      }
      const args = isPlainObject(params.arguments) ? params.arguments : {};
      try {
        const result = await tool.handler(args, deps);
        if (name.startsWith('kind.') && name !== 'kind.list' && name !== 'kind.get' && name !== 'kind.test') {
          broadcastNotification('notifications/tools/list_changed');
        }
        return {
          response: ok({
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
            isError: false,
          }),
        };
      } catch (err) {
        const info = faultInfoOf(err);
        return {
          response: ok({
            content: [{ type: 'text', text: JSON.stringify(info, null, 2) }],
            structuredContent: info,
            isError: true,
          }),
        };
      }
    }

    return { response: rpcErr(-32601, `不支持的 MCP 方法：${method}`) };
  }

  return async function handleMcpHttp(
    req: IncomingMessage,
    res: ServerResponse,
    readJsonBody: () => Promise<unknown>,
  ): Promise<void> {
    if (req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': mcp connected\n\n');
      sseStreams.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 30_000);
      req.on('close', () => {
        clearInterval(ping);
        sseStreams.delete(res);
      });
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (typeof sid === 'string') sessions.delete(sid);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    let body: unknown;
    try {
      body = await readJsonBody();
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    if (Array.isArray(body)) {
      const responses: unknown[] = [];
      let sessionId: string | undefined;
      for (const item of body) {
        if (!isPlainObject(item)) continue;
        const out = await handleRpc(item as JsonRpcRequest);
        if (out.sessionId) sessionId = out.sessionId;
        if (out.response !== undefined) responses.push(out.response);
      }
      if (responses.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      });
      res.end(JSON.stringify(responses));
      return;
    }

    if (!isPlainObject(body)) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }));
      return;
    }

    const out = await handleRpc(body as JsonRpcRequest);
    if (out.response === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      ...(out.sessionId ? { 'mcp-session-id': out.sessionId } : {}),
    });
    res.end(JSON.stringify(out.response));
  };
}
