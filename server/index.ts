import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { EdgeRecord, GraphRecord, NodeRecord } from '../engine';
import { examplePath } from './examples';
import { evaluateGraph, evaluateTest } from './evaluate';
import { listWeightFiles } from './host';
import {
  closeProject,
  deleteGraph,
  listInterfaces,
  onProjectChange,
  openProject,
  pickFolder,
  projectState,
  readGraph,
  saveGraph,
} from './project';

// Local calculation backend. The browser sends the graph to POST /api/run (or /api/test); the Vite dev server proxies /api here.
// It also owns the project folder: which folder is open, its graph files, and file watching for other windows.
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

async function readJson(req: IncomingMessage): Promise<unknown> {
  try {
    return JSON.parse(await readBody(req));
  } catch {
    throw new Error('请求体不是有效的 JSON');
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function requireGraphPath(url: URL): string {
  const graphPath = url.searchParams.get('path') ?? '';
  if (!graphPath) throw new Error('缺少图文件路径');
  return graphPath;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = url.pathname;
  try {
    if (req.method === 'GET' && route === '/api/weights') {
      send(res, 200, { files: listWeightFiles() });
      return;
    }

    if (req.method === 'GET' && route === '/api/project') {
      send(res, 200, projectState());
      return;
    }

    // Server-sent events: tells the browser when a graph file changed on disk.
    if (req.method === 'GET' && route === '/api/project/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');
      const ping = setInterval(() => res.write(': ping\n\n'), 30_000);
      const off = onProjectChange((changed) => res.write(`data: ${changed}\n\n`));
      req.on('close', () => {
        clearInterval(ping);
        off();
      });
      return;
    }

    if (req.method === 'POST' && route === '/api/project/open') {
      const body = (await readJson(req)) as { path?: unknown } | null;
      const dir = typeof body?.path === 'string' ? body.path : '';
      if (!dir) {
        send(res, 400, { error: '缺少文件夹路径' });
        return;
      }
      send(res, 200, openProject(dir));
      return;
    }

    // The folder of a shipped example. The view opens it as a project, so its main graph is the one shown.
    if (req.method === 'GET' && route === '/api/example') {
      send(res, 200, { path: examplePath(url.searchParams.get('name') ?? '') });
      return;
    }

    if (req.method === 'POST' && route === '/api/project/close') {
      closeProject();
      send(res, 200, projectState());
      return;
    }

    if (req.method === 'POST' && route === '/api/project/pick') {
      send(res, 200, { path: await pickFolder() });
      return;
    }

    if (req.method === 'GET' && route === '/api/project/graph') {
      const graphPath = requireGraphPath(url);
      send(res, 200, { path: graphPath, document: readGraph(graphPath) });
      return;
    }

    if (req.method === 'GET' && route === '/api/project/interfaces') {
      send(res, 200, { graphs: listInterfaces() });
      return;
    }

    if (req.method === 'POST' && route === '/api/project/graph') {
      const body = (await readJson(req)) as { path?: unknown; document?: unknown } | null;
      if (typeof body?.path !== 'string' || !body.path) {
        send(res, 400, { error: '缺少图文件路径' });
        return;
      }
      if (typeof body.document !== 'object' || body.document === null) {
        send(res, 400, { error: '缺少 document' });
        return;
      }
      saveGraph(body.path, body.document);
      send(res, 200, { saved: true, path: body.path });
      return;
    }

    if (req.method === 'DELETE' && route === '/api/project/graph') {
      const graphPath = requireGraphPath(url);
      deleteGraph(graphPath);
      send(res, 200, { deleted: true, path: graphPath });
      return;
    }

    if (req.method === 'POST' && (route === '/api/run' || route === '/api/test')) {
      const body = (await readJson(req)) as { nodes?: unknown; edges?: unknown } | null;
      if (typeof body !== 'object' || body === null || !Array.isArray(body.nodes) || !Array.isArray(body.edges)) {
        send(res, 400, { error: '请求体不是有效的 work-graph 文档' });
        return;
      }
      const graph: GraphRecord = { nodes: body.nodes as NodeRecord[], edges: body.edges as EdgeRecord[] };
      const evaluate = route === '/api/test' ? evaluateTest : evaluateGraph;
      send(res, 200, await evaluate(graph));
      return;
    }

    send(res, 404, { error: 'not found' });
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    send(res, 500, { error: errorMessage(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`work-graph server: http://127.0.0.1:${PORT}`);
});
