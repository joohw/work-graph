import type { IncomingMessage, ServerResponse } from 'node:http';
import { summaryOfRun } from '../engine';
import { listWeightFiles } from './host';
import type { McpCallContext } from './mcp';
import {
  deleteGraph,
  listInterfaces,
  readAllGraphs,
  readGraph,
  readLayout,
  saveGraph,
} from './project';
import type { ProjectRuntime } from './runtime';
import {
  clientIdFrom,
  clientIdOf,
  clientLabelOf,
  graphOfBody,
  readJson,
  readOptionalJson,
  requireGraphPath,
  send,
} from './httpUtils';
import {
  handleKindTest,
  handleKindView,
  handleKindsList,
  handleRunActionOrRead,
  handleSecretsRoute,
  runToResult,
  startRunInRuntime,
  streamProjectEvents,
} from './routesRuns';
import { handleWebhookTrigger } from './triggers';

type McpHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  readJsonBody: () => Promise<unknown>,
  ctx?: McpCallContext,
) => Promise<void>;

export async function handleProjectSubRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  projectId: string,
  sub: string,
  runtime: ProjectRuntime,
  handleMcp: McpHandler,
): Promise<boolean> {
  const repoDir = runtime.repoDir!;

  if (sub === 'mcp') {
    await handleMcp(req, res, () => readJson(req), { projectId });
    return true;
  }

  // Single-writer project lease routes
  if (req.method === 'GET' && sub === 'lease') {
    send(res, 200, { lease: runtime.leases.snapshot() });
    return true;
  }
  if (req.method === 'POST' && sub === 'lease/acquire') {
    const body = (await readOptionalJson(req)) as { clientId?: unknown; label?: unknown } | null;
    const cid = clientIdFrom(req, body);
    if (!cid) {
      send(res, 400, { error: '缺少客户端标识' });
      return true;
    }
    const result = runtime.leases.acquire(cid, clientLabelOf(req, body?.label));
    send(res, 200, { granted: result.granted, lease: result.snapshot });
    return true;
  }
  if (req.method === 'POST' && sub === 'lease/heartbeat') {
    const body = (await readOptionalJson(req)) as { clientId?: unknown; label?: unknown } | null;
    const cid = clientIdFrom(req, body);
    if (!cid) {
      send(res, 400, { error: '缺少客户端标识' });
      return true;
    }
    const result = runtime.leases.heartbeat(cid, clientLabelOf(req, body?.label));
    send(res, 200, { ok: result.ok, lease: result.snapshot });
    return true;
  }
  if (req.method === 'POST' && sub === 'lease/release') {
    const body = (await readOptionalJson(req)) as { clientId?: unknown } | null;
    const cid = clientIdFrom(req, body);
    if (!cid) {
      send(res, 400, { error: '缺少客户端标识' });
      return true;
    }
    send(res, 200, { lease: runtime.leases.release(cid) });
    return true;
  }

  if (req.method === 'GET' && sub === 'graphs') {
    send(res, 200, { graphs: readAllGraphs(repoDir) });
    return true;
  }
  if (req.method === 'GET' && sub === 'interfaces') {
    send(res, 200, { graphs: listInterfaces(repoDir) });
    return true;
  }
  if (sub === 'graph') {
    if (req.method === 'GET') {
      const graphPath = requireGraphPath(url);
      send(res, 200, {
        path: graphPath,
        document: readGraph(graphPath, repoDir),
        layout: readLayout(graphPath, repoDir),
      });
      return true;
    }
    if (req.method === 'POST') {
      runtime.leases.assertCanWrite(clientIdOf(req));
      const body = (await readJson(req)) as { path?: unknown; document?: unknown; layout?: unknown } | null;
      if (typeof body?.path !== 'string' || !body.path) {
        send(res, 400, { error: '缺少图文件路径' });
        return true;
      }
      if (typeof body.document !== 'object' || body.document === null) {
        send(res, 400, { error: '缺少 document' });
        return true;
      }
      saveGraph(body.path, body.document, body.layout, repoDir, clientIdOf(req));
      if (body.path === 'main.wg.json') runtime.syncTriggers();
      send(res, 200, { saved: true, path: body.path });
      return true;
    }
    if (req.method === 'DELETE') {
      runtime.leases.assertCanWrite(clientIdOf(req));
      const graphPath = requireGraphPath(url);
      deleteGraph(graphPath, repoDir, clientIdOf(req));
      send(res, 200, { deleted: true, path: graphPath });
      return true;
    }
  }
  if (req.method === 'GET' && sub === 'events') {
    streamProjectEvents(req, res, repoDir, runtime);
    return true;
  }
  if (req.method === 'GET' && sub === 'weights') {
    send(res, 200, { files: listWeightFiles(repoDir) });
    return true;
  }
  if (req.method === 'GET' && sub === 'kinds') {
    await handleKindsList(runtime, res);
    return true;
  }
  const pKindView = /^kinds\/([^/]+)\/view\.js$/.exec(sub);
  if (req.method === 'GET' && pKindView) {
    await handleKindView(runtime, decodeURIComponent(pKindView[1]), url, res);
    return true;
  }
  const pKindTest = /^kinds\/([^/]+)\/test$/.exec(sub);
  if (req.method === 'POST' && pKindTest) {
    runtime.leases.assertCanWrite(clientIdOf(req));
    await handleKindTest(runtime, decodeURIComponent(pKindTest[1]), req, res);
    return true;
  }

  // Secrets management (never returns values)
  if (await handleSecretsRoute(req, res, sub, runtime.secrets, () => runtime.leases.assertCanWrite(clientIdOf(req)))) {
    return true;
  }

  // Project-scoped runs
  if (req.method === 'GET' && sub === 'runs') {
    send(res, 200, {
      runs: await runtime.runManager.list(),
      clearedGraphs: runtime.clearedGraphs(),
    });
    return true;
  }
  if (req.method === 'POST' && sub === 'runs') {
    runtime.leases.assertCanWrite(clientIdOf(req));
    await startRunInRuntime(runtime, await readJson(req), res);
    return true;
  }
  if (req.method === 'POST' && sub === 'runs/clear') {
    runtime.leases.assertCanWrite(clientIdOf(req));
    const body = (await readOptionalJson(req)) as { graphPath?: unknown } | null;
    const graphPath =
      typeof body?.graphPath === 'string' && body.graphPath.trim() ? body.graphPath.trim() : 'main.wg.json';
    const clearedAt = await runtime.markCleared(graphPath);
    send(res, 200, { clearedAt, graphPath, clearedGraphs: runtime.clearedGraphs() });
    return true;
  }
  const pRunRoute = /^runs\/([^/]+)(?:\/(events|checkpoints|result|pause|resume|step|layer|stop|retry))?$/.exec(sub);
  if (pRunRoute) {
    if (req.method === 'POST' && pRunRoute[2]) {
      runtime.leases.assertCanWrite(clientIdOf(req));
    }
    return handleRunActionOrRead(req, res, url, runtime, decodeURIComponent(pRunRoute[1]), pRunRoute[2]);
  }
  if (req.method === 'POST' && (sub === 'run' || sub === 'test')) {
    runtime.leases.assertCanWrite(clientIdOf(req));
    const graph = graphOfBody(await readJson(req));
    if (!graph) {
      send(res, 400, { error: '请求体不是有效的 work-graph 文档' });
      return true;
    }
    send(res, 200, await runToResult(runtime, sub === 'test' ? 'test' : 'play', graph));
    return true;
  }

  if (sub === 'mode') {
    if (req.method === 'GET') {
      send(res, 200, {
        mode: runtime.mode,
        ...(runtime.sessionRunId ? { sessionRunId: runtime.sessionRunId } : {}),
      });
      return true;
    }
    if (req.method === 'POST') {
      runtime.leases.assertCanWrite(clientIdOf(req));
      const body = (await readJson(req)) as { mode?: unknown; graph?: unknown } | null;
      if (body?.mode !== 'edit' && body?.mode !== 'run') {
        send(res, 400, { error: 'mode 只能是 edit 或 run' });
        return true;
      }
      if (body.mode === 'run') {
        const result = await runtime.enterRunMode(graphOfBody(body.graph));
        send(res, 200, { mode: result.mode, run: summaryOfRun(result.run) });
      } else {
        const result = await runtime.enterEditMode();
        send(res, 200, { mode: result.mode, ...(result.run ? { run: summaryOfRun(result.run) } : {}) });
      }
      return true;
    }
  }
  const hookMatch = /^hooks\/([^/]+)$/.exec(sub);
  if (hookMatch) {
    await handleWebhookTrigger(req, res, url, runtime, decodeURIComponent(hookMatch[1]));
    return true;
  }

  return false;
}
