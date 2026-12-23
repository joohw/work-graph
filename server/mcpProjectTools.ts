import { Fault } from '../engine';
import { openProject, projectState } from './project';
import {
  requireString,
  resolveTarget,
  runGraphTarget,
  runSingleNodeTarget,
  summarizeRun,
  type McpToolDef,
} from './mcpContext';

export const PROJECT_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'projects.list',
    description: '列出所有后端托管项目与最近打开索引',
    inputSchema: { type: 'object', properties: {} },
    handler: (_args, deps) => {
      if (!deps.runtimes) return { projects: [], recent: [] };
      return { projects: deps.runtimes.listProjects(), recent: deps.runtimes.listRecentProjects() };
    },
  },
  {
    name: 'projects.create',
    description: '在后端创建一个独立隔离的新托管项目（可选指定内置模板）',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '可选项目 ID（字母数字及 - _）' },
        name: { type: 'string', description: '项目名称' },
        template: { type: 'string', description: '可选模板名，如 geo-workflow / llm-benchmark / mnist' },
      },
      required: ['name'],
    },
    handler: async (args, deps) => {
      if (!deps.runtimes) throw new Fault('mcp.unsupported', '当前 MCP 服务未启用多项目运行时');
      const project = await deps.runtimes.createProject({
        ...(typeof args.id === 'string' && args.id.trim() ? { id: args.id.trim() } : {}),
        name: requireString(args, 'name'),
        ...(typeof args.template === 'string' && args.template.trim() ? { template: args.template.trim() } : {}),
      });
      const runtime = deps.runtimes.forProject(project.id);
      return { project, state: { ...projectState(runtime.repoDir), usecase: runtime.usecase, readOnly: false } };
    },
  },
  {
    name: 'projects.delete',
    description: '删除指定托管项目及其隔离目录与运行记录',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
    },
    handler: async (args, deps) => {
      if (!deps.runtimes) throw new Fault('mcp.unsupported', '当前 MCP 服务未启用多项目运行时');
      const projectId = requireString(args, 'projectId');
      await deps.runtimes.deleteProject(projectId);
      return { deleted: true, id: projectId };
    },
  },
  {
    name: 'secrets.list',
    description: '列出指定托管项目已声明的项目密钥键名（仅返回键名，绝不暴露值）',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: '可选项目 ID（项目级 MCP 端点可省略）' } },
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx);
      if (!target.runtime) throw new Fault('mcp.unsupported', '仅托管项目支持项目密钥管理');
      return { projectId: target.projectId, keys: target.runtime.secrets.listKeys() };
    },
  },
  {
    name: 'secrets.declare',
    description: '为工作流预先声明所需的环境变量/密钥名称（若不存在则创建空占位，不覆盖用户已填密钥值）',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '可选项目 ID（项目级 MCP 端点可省略）' },
        keys: { type: 'array', items: { type: 'string' }, description: '需要声明的密钥键名列表，如 REPLICATE_API_TOKEN' },
      },
      required: ['keys'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx);
      if (!target.runtime) throw new Fault('mcp.unsupported', '仅托管项目支持项目密钥管理');
      if (!Array.isArray(args.keys) || !args.keys.every((k) => typeof k === 'string' && k.trim())) {
        throw new Fault('mcp.invalid_params', 'keys 必须是非空字符串数组');
      }
      const added: string[] = [];
      for (const rawKey of args.keys) {
        const key = rawKey.trim();
        if (!target.runtime.secrets.has(key)) {
          await target.runtime.secrets.set(key, '');
          added.push(key);
        }
      }
      return { projectId: target.projectId, keys: target.runtime.secrets.listKeys(), added };
    },
  },
  {
    name: 'project.state',
    description: '获取当前项目路径、usecase 与图文件列表（可指定 projectId）',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
    },
    handler: async (args, deps, ctx) => {
      const pid = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : ctx.projectId;
      if (!pid) return projectState();
      const target = await resolveTarget(args, deps, ctx);
      return { ...projectState(target.dir), projectId: target.projectId, usecase: target.runtime?.usecase ?? null, readOnly: false };
    },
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
    name: 'run.play',
    description:
      '在 play 模式运行图并返回结构化节点结果与错误；传 baseRunId（或 "latest"）/ reuseLatest 可增量复用未失效上游节点结果，避免重复调用付费 API',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        graph: { type: 'object', description: '可选内联图 { nodes, edges }' },
        baseRunId: { type: 'string', description: '可选基线运行 ID（传入 "latest" 自动复用最近一次运行）' },
        reuseLatest: { type: 'boolean', description: '为 true 时等价于 baseRunId: "latest"' },
      },
    },
    handler: (args, deps, ctx) => runGraphTarget(args, 'play', deps, ctx),
  },
  {
    name: 'run.test',
    description: '在 test 模式运行图（用测试输入喂给入口）并返回结构化节点结果与错误；支持 baseRunId / reuseLatest 增量复用',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        graph: { type: 'object', description: '可选内联图 { nodes, edges }' },
        baseRunId: { type: 'string', description: '可选基线运行 ID（传入 "latest" 自动复用最近一次运行）' },
        reuseLatest: { type: 'boolean', description: '为 true 时等价于 baseRunId: "latest"' },
      },
    },
    handler: (args, deps, ctx) => runGraphTarget(args, 'test', deps, ctx),
  },
  {
    name: 'run.node',
    description:
      '在隔离环境中单独试跑一个节点（不改动图文件，不重跑上游）。支持用 fromRunId: "latest" 自动注入上次运行的上游输出，或直接传 mock inputs',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
        nodeId: { type: 'string', description: '图中的目标节点 ID（与 kind 二选一，或配合 kind 覆盖类型）' },
        scope: { type: 'array', items: { type: 'string' }, description: '可选集群路径' },
        kind: { type: 'string', description: '可选节点类型（无 nodeId 时必传，有 nodeId 时可用于试跑新 kind）' },
        data: { type: 'object', description: '可选浅合并覆盖节点 data' },
        inputs: { type: 'array', description: '可选显式 mock 输入数组，按端口顺序传入' },
        fromRunId: { type: 'string', description: '可选历史运行 ID（支持 "latest"），省略 inputs 时自动提取该次运行中上游节点的输出' },
      },
    },
    handler: (args, deps, ctx) => runSingleNodeTarget(args, deps, ctx),
  },
  {
    name: 'run.report',
    description: '按 runId 查询运行报告（可按节点 key 过滤），保留 code/line/rootCause/blockedBy/inputs',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        runId: { type: 'string' },
        keys: { type: 'array', items: { type: 'string' } },
      },
      required: ['runId'],
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx);
      const runId = requireString(args, 'runId');
      const run = await target.runs.get(runId);
      if (!run) throw new Fault('run.not_found', `不存在运行：${runId}`);
      const keys = Array.isArray(args.keys) ? args.keys.filter((k): k is string => typeof k === 'string') : undefined;
      return summarizeRun(run, keys);
    },
  },
  {
    name: 'runs.list',
    description: '列出指定项目的历史运行记录与各图清空标记',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx);
      return {
        runs: await target.runs.list(),
        clearedGraphs: target.runtime?.clearedGraphs() ?? {},
      };
    },
  },
  {
    name: 'runs.clear',
    description: '清空指定图在画布上的当前结果显示（保留历史运行记录并广播给在线界面）',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: '图文件路径，默认 main.wg.json' },
      },
    },
    handler: async (args, deps, ctx) => {
      const target = await resolveTarget(args, deps, ctx);
      if (!target.runtime) throw new Fault('mcp.unsupported', '仅托管项目支持清空结果状态');
      const graphPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'main.wg.json';
      const clearedAt = await target.runtime.markCleared(graphPath);
      return { clearedAt, graphPath, clearedGraphs: target.runtime.clearedGraphs() };
    },
  },
];
