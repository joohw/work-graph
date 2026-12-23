import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MemoryRunStore, RunManager } from '../../engine';
import { clearProjectKinds, host, projectKinds, reloadProjectKinds } from '../host';
import { createMcpHandler } from '../mcp';
import { closeProject } from '../project';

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
