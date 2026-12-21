import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Edge, Node } from '@xyflow/react';
import { evaluateGraph, listWeightFiles } from './evaluate';

// Local calculation backend. The browser sends the graph to POST /api/run; the Vite dev server proxies /api here.
const PORT = Number(process.env.PORT ?? 8787);
const MAX_BODY_BYTES = 20 * 1024 * 1024;

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/api/weights') {
    send(res, 200, { files: listWeightFiles() });
    return;
  }
  if (req.method !== 'POST' || req.url !== '/api/run') {
    send(res, 404, { error: 'not found' });
    return;
  }

  let body: unknown;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    send(res, 400, { error: '请求体不是有效的 JSON' });
    return;
  }

  const graph = body as { nodes?: unknown; edges?: unknown } | null;
  if (typeof graph !== 'object' || graph === null || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    send(res, 400, { error: '请求体不是有效的 work-graph 文档' });
    return;
  }

  try {
    send(res, 200, evaluateGraph(graph.nodes as Node[], graph.edges as Edge[]));
  } catch (err) {
    send(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`work-graph server: http://127.0.0.1:${PORT}`);
});
