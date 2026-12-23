import fs from 'node:fs';
import path from 'node:path';
import { Fault, readGraph as parseGraphDocument } from '../engine';
import { serializeKind } from './kinds';
import { announceProjectChange, listGraphFiles, readGraph, readLayout, saveGraph } from './project';
import {
  computeAutoPositions,
  findNodeInGraph,
  graphLevelAtScope,
  isPlainObject,
  kindDirForName,
  loadValidatedGraph,
  optionalScope,
  requireString,
  resolveTarget,
  runCommandOnFile,
  saveCommandGraph,
  type McpToolDef,
} from './mcpContext';
import { KIND_GUIDE_DATA } from './mcpDocs';

export const GRAPH_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'graph.open',
    description: '列出项目图文件，或读取指定 .wg.json 图文档内容',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '相对项目根目录的图文件路径，如 main.wg.json；省略则返回图列表' },
      },
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx);
      const graphPath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!graphPath) return { graphs: listGraphFiles(target.dir) };
      return { path: graphPath, document: readGraph(graphPath, target.dir), layout: readLayout(graphPath, target.dir) };
    },
  },
  {
    name: 'graph.save',
    description: '校验并保存 .wg.json 图文档（可选同时保存 layout）',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string' },
        document: { type: 'object' },
        layout: { type: 'object' },
      },
      required: ['path', 'document'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true });
      const graphPath = requireString(args, 'path');
      const parsed = parseGraphDocument(args.document);
      if (parsed instanceof Fault) throw parsed;
      const layout =
        args.layout !== undefined
          ? args.layout
          : readLayout(graphPath, target.dir) ?? {
              format: 'work-graph-layout',
              version: 1,
              positions: computeAutoPositions(parsed),
            };
      saveGraph(graphPath, args.document, layout, target.dir);
      return { saved: true, path: graphPath };
    },
  },
  {
    name: 'graph.arrange',
    description: '自动按拓扑层级排布指定图中的节点坐标，并保存到 .layout.json 实时同步前端',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
      },
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true });
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const { rawDoc, graph } = loadValidatedGraph(target.dir, graphPath);
      const patch = computeAutoPositions(graph);
      saveCommandGraph(target, graphPath, rawDoc, graph, { autoArrange: true });
      return { arranged: true, path: graphPath, count: graph.nodes.length, positions: patch };
    },
  },
  {
    name: 'node.get',
    description: '读取指定节点的数据与上下游连线',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        id: { type: 'string', description: '节点 ID' },
        scope: { type: 'array', items: { type: 'string' }, description: '可选集群路径' },
      },
      required: ['id'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx);
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const id = requireString(args, 'id');
      const scope = optionalScope(args) ?? [];
      const { graph } = loadValidatedGraph(target.dir, graphPath);
      const level = graphLevelAtScope(graph, scope);
      const node = level.nodes.find((n) => n.id === id);
      if (!node) throw new Fault('node.not_found', `节点不存在：${id}`);
      const incoming = level.edges.filter((edge) => edge.target === id);
      const outgoing = level.edges.filter((edge) => edge.source === id);
      return { path: graphPath, node, incoming, outgoing };
    },
  },
  {
    name: 'node.add',
    description: '向图中添加一个指定 kind 的节点',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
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
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const kind = requireString(args, 'kind');
      const hasExplicitPos =
        isPlainObject(args.position) &&
        typeof args.position.x === 'number' &&
        Number.isFinite(args.position.x) &&
        typeof args.position.y === 'number' &&
        Number.isFinite(args.position.y);
      const position = hasExplicitPos
        ? { x: (args.position as { x: number }).x, y: (args.position as { y: number }).y }
        : { x: 60, y: 60 };
      const data = isPlainObject(args.data) ? args.data : undefined;
      const scope = optionalScope(args);
      const { result, graph } = runCommandOnFile(
        target,
        graphPath,
        { name: 'node.add', payload: { kind, position, ...(data ? { data } : {}), ...(scope ? { scope } : {}) } },
        { autoArrange: !hasExplicitPos && !scope?.length },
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
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        id: { type: 'string' },
        patch: { type: 'object' },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['id', 'patch'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const id = requireString(args, 'id');
      if (!isPlainObject(args.patch)) throw new Fault('mcp.invalid_params', 'patch 必须是 JSON 对象');
      const scope = optionalScope(args);
      const { graph } = runCommandOnFile(target, graphPath, {
        name: 'node.setData',
        payload: { id, patch: args.patch, ...(scope ? { scope } : {}) },
      });
      return { path: graphPath, id, node: findNodeInGraph(graph, id, scope ?? []) };
    },
  },
  {
    name: 'node.remove',
    description: '删除图中指定节点及关联连线',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        ids: { type: 'array', items: { type: 'string' } },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['ids'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      if (!Array.isArray(args.ids) || !args.ids.every((x) => typeof x === 'string')) {
        throw new Fault('mcp.invalid_params', 'ids 必须是字符串数组');
      }
      const scope = optionalScope(args);
      runCommandOnFile(
        target,
        graphPath,
        { name: 'node.remove', payload: { ids: args.ids, ...(scope ? { scope } : {}) } },
        { removedIds: args.ids },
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
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        source: { type: 'string' },
        sourceHandle: { type: 'string' },
        target: { type: 'string' },
        targetHandle: { type: 'string' },
        replace: { type: 'boolean' },
        arrange: { type: 'boolean', description: '连线后是否自动按层排布（默认 true）' },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['source', 'target'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const source = requireString(args, 'source');
      const targetNode = requireString(args, 'target');
      const scope = optionalScope(args);
      const { result } = runCommandOnFile(
        target,
        graphPath,
        {
          name: 'edge.connect',
          payload: {
            source,
            target: targetNode,
            ...(typeof args.sourceHandle === 'string' ? { sourceHandle: args.sourceHandle } : {}),
            ...(typeof args.targetHandle === 'string' ? { targetHandle: args.targetHandle } : {}),
            ...(typeof args.replace === 'boolean' ? { replace: args.replace } : {}),
            ...(scope ? { scope } : {}),
          },
        },
        { autoArrange: args.arrange !== false && !scope?.length },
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
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        ids: { type: 'array', items: { type: 'string' } },
        scope: { type: 'array', items: { type: 'string' } },
      },
      required: ['ids'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      if (!Array.isArray(args.ids) || !args.ids.every((x) => typeof x === 'string')) {
        throw new Fault('mcp.invalid_params', 'ids 必须是字符串数组');
      }
      const scope = optionalScope(args);
      runCommandOnFile(target, graphPath, {
        name: 'edge.disconnect',
        payload: { ids: args.ids, ...(scope ? { scope } : {}) },
      });
      return { path: graphPath, disconnected: args.ids };
    },
  },
  {
    name: 'kind.list',
    description: '列出当前项目可用的所有节点种类（系统、usecase、项目自定义 kind 及加载错误）',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { reloadKinds: true });
      const snap = target.projectKinds.current();
      return {
        kinds: target.getHost().kinds.map(serializeKind),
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
      properties: { projectId: { type: 'string' }, type: { type: 'string' } },
      required: ['type'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { reloadKinds: true });
      const type = requireString(args, 'type');
      const spec = target.getHost().kinds.find((k) => k.type === type);
      if (!spec) throw new Fault('node.unknown_kind', `未知的节点类型：${type}`);
      const entry = target.projectKinds.find(type);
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
    name: 'kind.guide',
    description:
      '返回自定义 kind 与内置节点完整开发契约（kind.json schema、compute.ts 签名、view.tsx 宿主允许导入的白名单、NodeContentProps、nodrag/Portal 约定及增量调试说明）',
    inputSchema: { type: 'object', properties: {} },
    handler: () => KIND_GUIDE_DATA,
  },
  {
    name: 'kind.create',
    description:
      '在项目中创建新的 kind 包（kind.json + 可选 compute.ts / view.tsx / tests.json），立即热加载无需重启。编写 view.tsx / manifest 前建议先调用 kind.guide 查看宿主白名单与契约',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        type: { type: 'string' },
        dir: { type: 'string', description: 'kinds/ 下的目录名，默认同 type' },
        manifest: {
          type: 'object',
          description:
            'kind.json 内容（若省略 type 会自动填入）。可选 ui.height：数字表示最小高度像素（项目自定义节点未设置时默认 180），"auto" 按端口数量自动计算最小高度（端口节距 14px 手柄 + 4px 间距）；系统内置上限 960px，用户还可在画布上拖动节点底边垂直缩放。',
        },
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
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const type = requireString(args, 'type');
      if (!isPlainObject(args.manifest)) throw new Fault('kind.invalid', 'manifest 必须是 JSON 对象');
      const existing = target.getHost().kinds.find((k) => k.type === type);
      if (existing && args.overwrite !== true) {
        throw new Fault('kind.conflict', `节点类型已存在：${type}`);
      }
      const kindDir = kindDirForName(target.dir, typeof args.dir === 'string' && args.dir.trim() ? args.dir : type);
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
      await target.reloadKinds();
      announceProjectChange('__kinds__', target.dir);
      const entry = target.projectKinds.find(type);
      if (!entry) {
        const err = target.projectKinds.current().errors.find((e) => e.dir === path.basename(kindDir) || e.type === type);
        if (err) throw new Fault(err.code, err.message, err.line);
        throw new Fault('kind.invalid', `未能加载 kind：${type}`);
      }
      return { info: entry.info, spec: serializeKind(entry.spec) };
    },
  },
  {
    name: 'kind.update',
    description: '更新已有项目 kind 包的 manifest / compute / view / tests，并立即热加载（契约详情见 kind.guide）',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        type: { type: 'string' },
        manifest: { type: 'object' },
        compute: { type: 'string' },
        view: { type: 'string' },
        tests: { oneOf: [{ type: 'array' }, { type: 'object' }, { type: 'string' }] },
      },
      required: ['type'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const type = requireString(args, 'type');
      const entry = target.projectKinds.find(type);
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
        const computeTarget =
          entry.computeFile ??
          path.join(entry.kindDir, typeof nextManifest.compute === 'string' ? nextManifest.compute : 'compute.ts');
        fs.writeFileSync(computeTarget, args.compute, 'utf8');
      }
      if (typeof args.view === 'string') {
        const viewTarget =
          entry.viewFile ??
          path.join(entry.kindDir, typeof nextManifest.view === 'string' ? nextManifest.view : 'view.tsx');
        fs.writeFileSync(viewTarget, args.view, 'utf8');
      }
      if (args.tests !== undefined) {
        const testsTarget =
          entry.testsFile ??
          path.join(entry.kindDir, typeof nextManifest.tests === 'string' ? nextManifest.tests : 'tests.json');
        const content = typeof args.tests === 'string' ? args.tests : `${JSON.stringify(args.tests, null, 2)}\n`;
        fs.writeFileSync(testsTarget, content, 'utf8');
      }
      await target.reloadKinds();
      announceProjectChange('__kinds__', target.dir);
      const updated = target.projectKinds.find(type);
      if (!updated) {
        const err = target.projectKinds.current().errors.find((e) => e.dir === entry.info.dir || e.type === type);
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
      properties: { projectId: { type: 'string' }, type: { type: 'string' } },
      required: ['type'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { writable: true, reloadKinds: true });
      const type = requireString(args, 'type');
      const entry = target.projectKinds.find(type);
      if (!entry) throw new Fault('node.unknown_kind', `项目内不存在 kind：${type}`);
      fs.rmSync(entry.kindDir, { recursive: true, force: true });
      await target.reloadKinds();
      announceProjectChange('__kinds__', target.dir);
      return { deleted: true, type };
    },
  },
  {
    name: 'kind.test',
    description: '校验指定 kind 的契约与 view 编译，并在隔离 worker 中运行 compute 单测用例',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        type: { type: 'string' },
        cases: { type: 'array', description: '可选覆盖用例数组，省略则读取 kind 包自带的 tests' },
      },
      required: ['type'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx, { reloadKinds: true });
      const type = requireString(args, 'type');
      return target.projectKinds.testKind(type, args.cases);
    },
  },
];
