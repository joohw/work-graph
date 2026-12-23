import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import {
  Fault,
  RunManager,
  type EdgeRecord,
  type GraphRecord,
  type NodeRecord,
  type RunEvent,
  type RunMode,
} from '../engine';
import { examplePath } from './examples';
import { ProcessConnectorRuntime } from './connector';
import { toRunResult } from './evaluate';
import { runProgress } from './progress';
import { host, listWeightFiles } from './host';
import { FileRunStore } from './runStore';
import {
  closeProject,
  deleteGraph,
  listInterfaces,
  onProjectChange,
  openProject,
  pickFolder,
  projectDir,
  projectState,
  readAllGraphs,
  readGraph,
  readLayout,
  saveGraph,
} from './project';

// Local calculation backend. The browser sends the graph to POST /api/run (or /api/test); the Vite dev server proxies /api here.
// It also owns the project folder: which folder is open, its graph files, and file watching for other windows.
const PORT = Number(process.env.PORT ?? 55554);
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const DATA_DIR = process.env.WORK_GRAPH_DATA_DIR
  ? path.resolve(process.env.WORK_GRAPH_DATA_DIR)
  : path.resolve(process.cwd(), 'data');

const runs = new RunManager({
  store: new FileRunStore(path.join(DATA_DIR, 'runs')),
  host,
  connector: new ProcessConnectorRuntime(),
});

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

function graphOfBody(body: unknown): GraphRecord | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const graph = body as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return undefined;
  return { nodes: graph.nodes as NodeRecord[], edges: graph.edges as EdgeRecord[] };
}

function faultStatus(err: unknown): number {
  if (!(err instanceof Fault)) return 500;
  if (err.code === 'run.not_found') return 404;
  if (err.code === 'run.exists' || err.code === 'run.not_active' || err.code === 'run.state') return 409;
  return 400;
}

async function runToResult(mode: RunMode, graph: GraphRecord) {
  const started = await runs.start(mode, graph);
  const done = await runs.wait(started.id);
  if (!done) throw new Error('运行记录丢失');
  const hasNodes = done.report && Object.keys(done.report.nodes).length > 0;
  if (done.status === 'failed' && !hasNodes) throw new Error(done.error?.message ?? '运行失败');
  if (!done.report) throw new Error(done.error?.message ?? '运行没有结果');
  return toRunResult(done.report);
}

// SSE stream for one run. Existing events are replayed first, then live events follow until run.finished.
async function followRunEvents(req: IncomingMessage, res: ServerResponse, id: string, after: number): Promise<void> {
  const run = await runs.get(id);
  if (!run) {
    send(res, 404, { error: `不存在运行：${id}` });
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  let lastSeq = after;
  let ready = false;
  let ended = false;
  const buffered: RunEvent[] = [];
  // The event id lets a reconnecting EventSource resume after the last event it received.
  const write = (event: RunEvent) => {
    if (!ended) res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    cleanup();
    res.end();
  };
  const onEvent = (event: RunEvent) => {
    if (event.seq <= lastSeq) return;
    if (!ready) {
      buffered.push(event);
      return;
    }
    lastSeq = event.seq;
    write(event);
    if (event.type === 'run.finished') finish();
  };
  const unsubscribe = runs.subscribe(id, onEvent);
  const ping = setInterval(() => res.write(': ping\n\n'), 30_000);
  const cleanup = () => {
    clearInterval(ping);
    unsubscribe();
  };
  req.on('close', () => {
    ended = true;
    cleanup();
  });
  // The run's completion ends the stream even when its final event could not be written to the log.
  if (runs.isActive(id)) void runs.wait(id).then(finish, finish);

  for (const event of await runs.events(id, after)) {
    if (event.seq <= lastSeq) continue;
    lastSeq = event.seq;
    write(event);
    if (event.type === 'run.finished') ready = true;
  }
  ready = true;
  for (const event of buffered.sort((a, b) => a.seq - b.seq)) {
    if (event.seq <= lastSeq) continue;
    lastSeq = event.seq;
    write(event);
  }
  if (!runs.isActive(id)) {
    finish();
    return;
  }
  if (buffered.some((e) => e.type === 'run.finished')) finish();
}

await runs.recover();

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = url.pathname;
  try {
    if (req.method === 'GET' && route === '/api/runs') {
      send(res, 200, { runs: await runs.list() });
      return;
    }

    if (req.method === 'POST' && route === '/api/runs') {
      const body = (await readJson(req)) as {
        mode?: unknown;
        graph?: unknown;
        paused?: unknown;
        baseRunId?: unknown;
      } | null;
      if (body?.mode !== undefined && body.mode !== 'play' && body.mode !== 'test') {
        send(res, 400, { error: 'mode 只能是 play 或 test' });
        return;
      }
      if (body?.baseRunId !== undefined && typeof body.baseRunId !== 'string') {
        send(res, 400, { error: 'baseRunId 必须是字符串' });
        return;
      }
      const graph = graphOfBody(body?.graph);
      if (!graph) {
        send(res, 400, { error: '缺少有效的 graph' });
        return;
      }
      const baseRunId = typeof body?.baseRunId === 'string' && body.baseRunId ? body.baseRunId : undefined;
      send(res, 200, {
        run: await runs.start(body?.mode === 'test' ? 'test' : 'play', graph, {
          paused: body?.paused === true,
          ...(baseRunId ? { baseRunId } : {}),
        }),
      });
      return;
    }

    const runRoute = /^\/api\/runs\/([^/]+)(?:\/(events|checkpoints|result|pause|resume|step|layer|stop|retry))?$/.exec(route);
    if (runRoute) {
      const id = decodeURIComponent(runRoute[1]);
      const action = runRoute[2];
      if (req.method === 'GET' && !action) {
        const run = await runs.get(id);
        if (!run) {
          send(res, 404, { error: `不存在运行：${id}` });
          return;
        }
        send(res, 200, { run });
        return;
      }
      if (req.method === 'GET' && action === 'checkpoints') {
        const run = await runs.get(id);
        if (!run) {
          send(res, 404, { error: `不存在运行：${id}` });
          return;
        }
        send(res, 200, { checkpoints: await runs.listCheckpoints(id) });
        return;
      }
      // The result settled so far, and the nodes executing now. See runProgress for when a run carries an error instead.
      if (req.method === 'GET' && action === 'result') {
        const progress = await runProgress(runs, id);
        if (!progress) {
          send(res, 404, { error: `不存在运行：${id}` });
          return;
        }
        send(res, 200, progress);
        return;
      }
      if (req.method === 'GET' && action === 'events') {
        // A reconnecting EventSource sends the last id it received; it resumes after that event.
        const resumeAfter = Number(req.headers['last-event-id'] ?? 0) || 0;
        const after = Math.max(0, Number(url.searchParams.get('after') ?? '0') || 0, resumeAfter);
        if (url.searchParams.get('follow') === '1') {
          await followRunEvents(req, res, id, after);
          return;
        }
        const run = await runs.get(id);
        if (!run) {
          send(res, 404, { error: `不存在运行：${id}` });
          return;
        }
        send(res, 200, { run, events: await runs.events(id, after) });
        return;
      }
      if (req.method === 'POST' && action) {
        const run =
          action === 'pause'
            ? await runs.pause(id)
            : action === 'resume'
              ? await runs.resume(id)
              : action === 'step'
                ? await runs.step(id)
                : action === 'layer'
                  ? await runs.stepLayer(id)
                  : action === 'stop'
                    ? await runs.stop(id)
                    : await runs.retry(id);
        send(res, 200, { run });
        return;
      }
    }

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
      send(res, 200, { path: graphPath, document: readGraph(graphPath), layout: readLayout(graphPath) });
      return;
    }

    if (req.method === 'GET' && route === '/api/project/interfaces') {
      send(res, 200, { graphs: listInterfaces() });
      return;
    }

    if (req.method === 'GET' && route === '/api/project/graphs') {
      send(res, 200, { graphs: readAllGraphs() });
      return;
    }

    if (req.method === 'POST' && route === '/api/project/graph') {
      const body = (await readJson(req)) as { project?: unknown; path?: unknown; document?: unknown; layout?: unknown } | null;
      if (typeof body?.path !== 'string' || !body.path) {
        send(res, 400, { error: '缺少图文件路径' });
        return;
      }
      if (typeof body.document !== 'object' || body.document === null) {
        send(res, 400, { error: '缺少 document' });
        return;
      }
      // Another window may have opened another folder since this graph was loaded. Its graph must not land there.
      if (body.project !== projectDir()) {
        send(res, 409, { error: '项目已在别处切换，这次修改没有保存' });
        return;
      }
      saveGraph(body.path, body.document, body.layout);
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
      const body = (await readJson(req)) as unknown;
      const graph = graphOfBody(body);
      if (!graph) {
        send(res, 400, { error: '请求体不是有效的 work-graph 文档' });
        return;
      }
      send(res, 200, await runToResult(route === '/api/test' ? 'test' : 'play', graph));
      return;
    }

    send(res, 404, { error: 'not found' });
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    send(res, faultStatus(err), { error: errorMessage(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`work-graph server: http://127.0.0.1:${PORT}`);
});
