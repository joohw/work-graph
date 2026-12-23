import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MemoryRunStore, RunManager } from '../../engine';
import { createAppServer } from '../app';
import { clearProjectKinds, host, projectKinds, reloadProjectKinds } from '../host';
import { createMcpHandler } from '../mcp';
import { closeProject } from '../project';
import { ProjectRuntimeManager } from '../runtime';

async function startTestMcpServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const runs = new RunManager({ store: new MemoryRunStore(), host });
  const handler = createMcpHandler({
    runs,
    host,
    projectKinds,
    reloadKinds: reloadProjectKinds,
  });
  const server: Server = createServer((req, res) => {
    if (req.url !== '/mcp') {
      res.writeHead(404);
      res.end();
      return;
    }
    const readJson = () =>
      new Promise<unknown>((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
        req.on('error', reject);
      });
    void handler(req, res, readJson);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    url: `http://127.0.0.1:${addr.port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function rpc(url: string, id: number, method: string, params?: Record<string, unknown>) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as {
    jsonrpc: string;
    id: number;
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
  };
}

async function callTool<T = Record<string, unknown>>(
  url: string,
  id: number,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: T }> {
  const reply = await rpc(url, id, 'tools/call', { name, arguments: args });
  assert.equal(reply.error, undefined, `unexpected RPC error: ${reply.error?.message}`);
  const result = reply.result as { isError: boolean; structuredContent: T };
  return { isError: result.isError, data: result.structuredContent };
}

test('MCP endpoint handles initialize, node code fix loop (#1), and dynamic canvas kind workflow (#2-#5)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-mcp-'));
  const srv = await startTestMcpServer();
  let seq = 1;

  try {
    // 1. Initialize & tools/list
    const init = await rpc(srv.url, seq++, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-agent', version: '1.0' },
    });
    assert.equal((init.result?.serverInfo as { name: string }).name, 'work-graph');

    const listed = await rpc(srv.url, seq++, 'tools/list');
    const toolNames = ((listed.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
    assert.ok(toolNames.includes('kind.create'));
    assert.ok(toolNames.includes('kind.test'));
    assert.ok(toolNames.includes('run.play'));
    assert.ok(toolNames.includes('run.report'));

    // 2. Open project and create a graph with a buggy calcExec node + downstream calcDelay node (#1)
    const opened = await callTool(srv.url, seq++, 'project.open', { path: root });
    assert.equal(opened.isError, false);

    const saved = await callTool(srv.url, seq++, 'graph.save', {
      path: 'main.wg.json',
      document: {
        format: 'work-graph',
        version: 1,
        nodes: [
          {
            id: 'exec1',
            type: 'calcExec',
            data: {
              label: '计算',
              code: 'const x = 1;\nthrow new Error("broken line 2");',
              timeoutMs: 5000,
            },
          },
          { id: 'delay1', type: 'calcDelay', data: { label: '延迟', ms: 0 } },
        ],
        edges: [{ id: 'e1', source: 'exec1', target: 'delay1', targetHandle: 'in' }],
      },
    });
    assert.equal(saved.isError, false);

    const failRun = await callTool<{
      runId: string;
      status: string;
      nodes: Record<string, { state: string; error?: { code: string; message: string; line?: number }; rootCause?: unknown; blockedBy?: unknown }>;
    }>(srv.url, seq++, 'run.play', { path: 'main.wg.json' });
    assert.equal(failRun.isError, false);
    assert.equal(failRun.data.status, 'failed');
    assert.equal(failRun.data.nodes.exec1.state, 'failed');
    assert.equal(failRun.data.nodes.exec1.error?.code, 'exec.error');
    assert.equal(failRun.data.nodes.exec1.error?.line, 2);
    assert.equal(failRun.data.nodes.delay1.state, 'blocked');
    assert.deepEqual(failRun.data.nodes.delay1.blockedBy, { path: [], nodeId: 'exec1' });

    // Fix code via node.update and re-run
    const updated = await callTool(srv.url, seq++, 'node.update', {
      path: 'main.wg.json',
      id: 'exec1',
      patch: { code: 'return 42;' },
    });
    assert.equal(updated.isError, false);

    const okRun = await callTool<{ runId: string; status: string }>(srv.url, seq++, 'run.play', { path: 'main.wg.json' });
    assert.equal(okRun.data.status, 'succeeded');

    const report = await callTool<{ nodes: Record<string, { state: string; value?: unknown }> }>(
      srv.url,
      seq++,
      'run.report',
      { runId: okRun.data.runId, keys: ['delay1'] },
    );
    assert.equal(report.data.nodes.delay1.state, 'done');
    assert.equal(report.data.nodes.delay1.value, 42);

    // 3. Create a <canvas> drawing board kind via MCP (#2-#5)
    const createdKind = await callTool<{ info: { type: string; hasView: boolean; hash: string } }>(
      srv.url,
      seq++,
      'kind.create',
      {
        type: 'canvasBoard',
        manifest: {
          version: 1,
          label: '手绘板',
          role: 'compute',
          inputs: [],
          output: 'matrix',
          defaultData: { size: 2, pixels: [0, 0, 0, 0] },
        },
        compute: `export default function compute(data: { size?: number; pixels?: number[] }) {
  const size = Number(data.size ?? 2);
  const pixels = Array.isArray(data.pixels) ? data.pixels : [];
  const out: number[][] = [];
  for (let r = 0; r < size; r++) {
    out.push(pixels.slice(r * size, (r + 1) * size).map((v) => (v ? 1 : 0)));
  }
  return out;
}`,
        view: `import { useEffect, useRef } from 'react';
import type { NodeContentProps } from 'work-graph/ui';
export default function View({ data, updateNode }: NodeContentProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pixels = Array.isArray(data.pixels) ? data.pixels : [0, 0, 0, 0];
  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.fillRect(0, 0, 16, 16);
  }, [pixels]);
  return <canvas ref={canvasRef} width={16} height={16} onClick={() => updateNode({ pixels: [1, 0, 0, 1] })} />;
}`,
        tests: [
          { name: '全 0 像素 -> 全 0 矩阵', data: { size: 2, pixels: [0, 0, 0, 0] }, expected: [[0, 0], [0, 0]] },
          { name: '指定像素 -> 对应位置为 1', data: { size: 2, pixels: [0, 1, 0, 0] }, expected: [[0, 1], [0, 0]] },
        ],
      },
    );
    assert.equal(createdKind.isError, false);
    assert.equal(createdKind.data.info.type, 'canvasBoard');
    assert.equal(createdKind.data.info.hasView, true);

    // 4. Unit-test the kind first via kind.test (#5)
    const kindTest = await callTool<{ ok: boolean; passed: number; total: number; view: { ok: boolean } }>(
      srv.url,
      seq++,
      'kind.test',
      { type: 'canvasBoard' },
    );
    assert.equal(kindTest.isError, false);
    assert.equal(kindTest.data.ok, true);
    assert.equal(kindTest.data.view.ok, true);
    assert.equal(kindTest.data.passed, 2);
    assert.equal(kindTest.data.total, 2);

    // 5. Add canvasBoard to main.wg.json, wire into calcExec, update pixels, and run
    const addedBoard = await callTool<{ id: string }>(srv.url, seq++, 'node.add', {
      path: 'main.wg.json',
      kind: 'canvasBoard',
      position: { x: 0, y: 0 },
      data: { size: 2, pixels: [1, 0, 1, 0] },
    });
    const boardId = addedBoard.data.id;

    const addedSum = await callTool<{ id: string }>(srv.url, seq++, 'node.add', {
      path: 'main.wg.json',
      kind: 'calcExec',
      position: { x: 300, y: 0 },
      data: {
        code: 'const m = inputs[0] || []; return m.flat().reduce((a, b) => a + b, 0);',
      },
    });
    const sumId = addedSum.data.id;

    const connected = await callTool(srv.url, seq++, 'edge.connect', {
      path: 'main.wg.json',
      source: boardId,
      target: sumId,
      targetHandle: 'in-0',
    });
    assert.equal(connected.isError, false);

    const graphRun = await callTool<{
      status: string;
      kinds?: Record<string, { version?: number | string; hash?: string }>;
      nodes: Record<string, { state: string; value?: unknown }>;
    }>(srv.url, seq++, 'run.play', { path: 'main.wg.json' });
    assert.equal(graphRun.data.status, 'succeeded');
    assert.deepEqual(graphRun.data.nodes[boardId].value, [[1, 0], [1, 0]]);
    assert.equal(graphRun.data.nodes[sumId].value, 2);
    assert.equal(graphRun.data.kinds?.canvasBoard?.hash, createdKind.data.info.hash);

    // 6. Deleting the kind reports readable node.unknown_kind on subsequent run
    const deleted = await callTool(srv.url, seq++, 'kind.delete', { type: 'canvasBoard' });
    assert.equal(deleted.isError, false);

    const afterDelete = await callTool<{
      status: string;
      nodes: Record<string, { state: string; error?: { code: string } }>;
    }>(srv.url, seq++, 'run.play', { path: 'main.wg.json' });
    assert.equal(afterDelete.data.status, 'failed');
    assert.equal(afterDelete.data.nodes[boardId].error?.code, 'node.unknown_kind');
  } finally {
    closeProject();
    clearProjectKinds();
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP acts as a first-class builder across managed projects: create, secrets.declare, nodes, arrange, run, and clear', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-mcp-platform-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const app = createAppServer(runtimes);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const addr = app.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const mcpUrl = `${baseUrl}/mcp`;

  try {
    let seq = 1;
    const init = await rpc(mcpUrl, seq++, 'initialize', { protocolVersion: '2025-03-26' });
    assert.ok(init.result);

    // 1. Create a managed project via MCP
    const created = await callTool<{ project: { id: string; name: string } }>(mcpUrl, seq++, 'projects.create', {
      id: 'mcp-first-class',
      name: 'MCP First-Class Workflow',
    });
    assert.equal(created.isError, false);
    assert.equal(created.data.project.id, 'mcp-first-class');

    const listed = await callTool<{ projects: Array<{ id: string }> }>(mcpUrl, seq++, 'projects.list');
    assert.ok(listed.data.projects.some((p) => p.id === 'mcp-first-class'));

    // 2. Declare required secret key without returning values
    const declared = await callTool<{ keys: string[]; added: string[] }>(mcpUrl, seq++, 'secrets.declare', {
      projectId: 'mcp-first-class',
      keys: ['DEMO_API_KEY'],
    });
    assert.equal(declared.isError, false);
    assert.deepEqual(declared.data.keys, ['DEMO_API_KEY']);
    assert.deepEqual(declared.data.added, ['DEMO_API_KEY']);

    // 3. Build workflow via per-project /api/projects/:id/mcp endpoint, auto-arrange, run, and clear
    const projectMcpUrl = `${baseUrl}/api/projects/mcp-first-class/mcp`;
    const n1 = await callTool<{ id: string }>(projectMcpUrl, seq++, 'node.add', {
      kind: 'calcNumber',
      data: { value: 21 },
    });
    const n2 = await callTool<{ id: string }>(projectMcpUrl, seq++, 'node.add', {
      kind: 'calcExec',
      data: { code: 'return Number(inputs[0]) * 2;' },
    });
    await callTool(projectMcpUrl, seq++, 'edge.connect', {
      source: n1.data.id,
      target: n2.data.id,
      targetHandle: 'in-0',
    });

    const autoLayouted = await callTool<{
      layout?: { positions?: Record<string, { x: number; y: number }> };
    }>(projectMcpUrl, seq++, 'graph.open', { path: 'main.wg.json' });
    const p1 = autoLayouted.data.layout?.positions?.[n1.data.id];
    const p2 = autoLayouted.data.layout?.positions?.[n2.data.id];
    assert.ok(p1 && p2, 'edge.connect should auto-populate layout positions');
    assert.ok(p2.x > p1.x, 'target node should be automatically placed to the right of source node');

    const arranged = await callTool<{ arranged: boolean; count: number }>(projectMcpUrl, seq++, 'graph.arrange');
    assert.equal(arranged.isError, false);
    assert.equal(arranged.data.arranged, true);
    assert.equal(arranged.data.count, 2);

    const played = await callTool<{ status: string; nodes: Record<string, { value?: unknown }> }>(
      projectMcpUrl,
      seq++,
      'run.play',
    );
    assert.equal(played.data.status, 'succeeded');
    assert.equal(played.data.nodes[n2.data.id].value, 42);

    const runsBeforeClear = await callTool<{ runs: unknown[]; clearedGraphs: Record<string, number> }>(
      projectMcpUrl,
      seq++,
      'runs.list',
    );
    assert.equal(runsBeforeClear.data.runs.length, 1);

    const cleared = await callTool<{ clearedGraphs: Record<string, number> }>(projectMcpUrl, seq++, 'runs.clear');
    assert.ok(typeof cleared.data.clearedGraphs['main.wg.json'] === 'number');
  } finally {
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await new Promise<void>((resolve) => app.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('MCP exposes self-documenting resources/guide, node.get edges, incremental baseRunId, and isolated run.node', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-mcp-debug-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const app = createAppServer(runtimes);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const addr = app.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Local HTTP counter to prove upstream httpRequest is NOT re-invoked during run.node or incremental run.play
  let httpHits = 0;
  const counterSrv = createServer((_req, res) => {
    httpHits += 1;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`hit-${httpHits}`);
  });
  await new Promise<void>((resolve) => counterSrv.listen(0, '127.0.0.1', resolve));
  const counterAddr = counterSrv.address();
  assert.ok(counterAddr && typeof counterAddr === 'object');
  const counterUrl = `http://127.0.0.1:${counterAddr.port}/ping`;

  try {
    let seq = 1;
    const globalMcp = `${baseUrl}/mcp`;
    const init = await rpc(globalMcp, seq++, 'initialize', { protocolVersion: '2025-03-26' });
    assert.equal(typeof init.result?.instructions, 'string');
    assert.ok((init.result?.instructions as string).includes('kind.guide'));
    assert.ok((init.result?.capabilities as { resources?: unknown })?.resources);

    const resList = await rpc(globalMcp, seq++, 'resources/list');
    const uris = ((resList.result?.resources as Array<{ uri: string }>) ?? []).map((r) => r.uri);
    assert.ok(uris.includes('work-graph://docs/kind-authoring'));
    assert.ok(uris.includes('work-graph://docs/builtin-kinds'));

    const resRead = await rpc(globalMcp, seq++, 'resources/read', { uri: 'work-graph://docs/kind-authoring' });
    const contents = (resRead.result?.contents as Array<{ text: string }>) ?? [];
    assert.ok(contents[0]?.text.includes('createPortal'));

    const guide = await callTool<{
      viewContract: { hostExternals: Record<string, unknown> };
      roles: Array<{ role: string }>;
    }>(globalMcp, seq++, 'kind.guide');
    assert.equal(guide.isError, false);
    assert.ok(guide.data.viewContract.hostExternals['react-dom']);
    assert.ok(guide.data.roles.some((r) => r.role === 'preview'));

    await callTool(globalMcp, seq++, 'projects.create', { id: 'debug-proj', name: 'Debug Project' });
    const projMcp = `${baseUrl}/api/projects/debug-proj/mcp`;

    await callTool(projMcp, seq++, 'graph.save', {
      path: 'main.wg.json',
      document: {
        format: 'work-graph',
        version: 1,
        nodes: [
          { id: 'up', type: 'httpRequest', data: { method: 'GET', url: counterUrl } },
          { id: 'down', type: 'calcExec', data: { code: 'return `v1:${inputs[0]}`;' } },
        ],
        edges: [{ id: 'e1', source: 'up', target: 'down', targetHandle: 'in-0' }],
      },
    });

    const nodeInfo = await callTool<{
      node: { id: string };
      incoming: Array<{ id: string }>;
      outgoing: Array<{ id: string }>;
    }>(projMcp, seq++, 'node.get', { id: 'down' });
    assert.equal(nodeInfo.data.node.id, 'down');
    assert.equal(nodeInfo.data.incoming.length, 1);
    assert.equal(nodeInfo.data.outgoing.length, 0);

    const first = await callTool<{ runId: string; status: string; nodes: Record<string, { value?: unknown }> }>(
      projMcp,
      seq++,
      'run.play',
    );
    assert.equal(first.data.status, 'succeeded');
    assert.equal(first.data.nodes.down.value, 'v1:hit-1');
    assert.equal(httpHits, 1);

    // run.node reuses upstream output from "latest" without hitting counterUrl again
    const single = await callTool<{
      nodeId: string;
      fromRunId: string;
      status: string;
      value?: unknown;
    }>(projMcp, seq++, 'run.node', {
      nodeId: 'down',
      fromRunId: 'latest',
      data: { code: 'return `mock:${inputs[0]}`;' },
    });
    assert.equal(single.isError, false);
    assert.equal(single.data.status, 'done');
    assert.equal(single.data.fromRunId, first.data.runId);
    assert.equal(single.data.value, 'mock:hit-1');
    assert.equal(httpHits, 1);

    // Modify downstream node and incrementally run via baseRunId: "latest"
    await callTool(projMcp, seq++, 'node.update', {
      id: 'down',
      patch: { code: 'return `v2:${inputs[0]}`;' },
    });
    const second = await callTool<{
      runId: string;
      baseRunId?: string;
      status: string;
      nodes: Record<string, { value?: unknown }>;
    }>(projMcp, seq++, 'run.play', { baseRunId: 'latest' });
    assert.equal(second.data.status, 'succeeded');
    assert.equal(second.data.baseRunId, first.data.runId);
    assert.equal(second.data.nodes.down.value, 'v2:hit-1');
    assert.equal(httpHits, 1, 'upstream httpRequest should be reused from baseRunId');
  } finally {
    await new Promise<void>((resolve) => counterSrv.close(() => resolve()));
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await new Promise<void>((resolve) => app.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
