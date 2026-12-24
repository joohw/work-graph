import { createServer, type Server } from 'node:http';
import { summaryOfRun, type RunSummary } from '../engine';
import { examplePath } from './examples';
import { host, listWeightFiles } from './host';
import { createMcpHandler } from './mcp';
import {
  closeProject,
  deleteGraph,
  listInterfaces,
  openProject,
  pickFolder,
  projectDir,
  projectState,
  readAllGraphs,
  readGraph,
  readLayout,
  saveGraph,
} from './project';
import { ProjectRuntimeManager } from './runtime';
import {
  clientIdOf,
  errorMessage,
  faultStatus,
  graphOfBody,
  projectIdOfBody,
  projectIdOfUrl,
  projectOfBody,
  projectOfUrl,
  readBody,
  readJson,
  readOptionalJson,
  requireGraphPath,
  send,
} from './httpUtils';
import { handleProjectSubRoute } from './routesProjectSub';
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

export function createAppServer(runtimes: ProjectRuntimeManager): Server {
  const defaultRt = runtimes.defaultRuntime();
  const handleMcp = createMcpHandler({
    runs: defaultRt.runManager,
    host,
    projectKinds: defaultRt.kindsRegistry(),
    reloadKinds: () => defaultRt.reloadKinds(),
    runtimes,
  });

  return createServer(async (req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type, mcp-session-id, last-event-id, x-wg-client-id');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const route = url.pathname;
    try {
      if (route === '/api/secrets' || route.startsWith('/api/secrets/')) {
        const sub = route.slice('/api/'.length);
        if (await handleSecretsRoute(req, res, sub, runtimes.globalSecrets)) return;
      }

      if (req.method === 'GET' && route === '/api/projects') {
        send(res, 200, { projects: runtimes.listProjects(), recent: runtimes.listRecentProjects() });
        return;
      }

      if (req.method === 'POST' && route === '/api/projects') {
        const body = (await readJson(req)) as { id?: unknown; name?: unknown; template?: unknown } | null;
        if (typeof body?.name !== 'string' || !body.name.trim()) {
          send(res, 400, { error: '缺少项目名称 name' });
          return;
        }
        if (body.id !== undefined && typeof body.id !== 'string') {
          send(res, 400, { error: 'id 必须是字符串' });
          return;
        }
        if (body.template !== undefined && typeof body.template !== 'string') {
          send(res, 400, { error: 'template 必须是字符串' });
          return;
        }
        const project = await runtimes.createProject({
          ...(body.id ? { id: body.id } : {}),
          name: body.name,
          ...(body.template ? { template: body.template } : {}),
        });
        send(res, 201, { project });
        return;
      }

      const projectSubRoute = /^\/api\/projects\/([^/]+)(?:\/(.*))?$/.exec(route);
      if (projectSubRoute) {
        const projectId = decodeURIComponent(projectSubRoute[1]);
        const sub = projectSubRoute[2] ?? '';

        if (!sub) {
          if (req.method === 'GET') {
            const meta = runtimes.getProject(projectId);
            if (!meta) {
              send(res, 404, { error: `不存在项目：${projectId}` });
              return;
            }
            await runtimes.touchRecent(projectId);
            const runtime = runtimes.forProject(projectId);
            const state = projectState(runtime.repoDir);
            send(res, 200, {
              project: meta,
              state: { ...state, usecase: runtime.usecase, readOnly: false },
            });
            return;
          }
          if (req.method === 'PATCH') {
            runtimes.forProject(projectId).leases.assertCanWrite(clientIdOf(req));
            const body = (await readJson(req)) as { name?: unknown } | null;
            if (body?.name !== undefined && typeof body.name !== 'string') {
              send(res, 400, { error: 'name 必须是字符串' });
              return;
            }
            const project = await runtimes.updateProject(projectId, {
              ...(typeof body?.name === 'string' ? { name: body.name } : {}),
            });
            send(res, 200, { project });
            return;
          }
          if (req.method === 'DELETE') {
            runtimes.forProject(projectId).leases.assertCanWrite(clientIdOf(req));
            await runtimes.deleteProject(projectId);
            send(res, 200, { deleted: true, id: projectId });
            return;
          }
        }

        const runtime = runtimes.forProject(projectId);
        if (await handleProjectSubRoute(req, res, url, projectId, sub, runtime, handleMcp)) return;
      }

      // --- Legacy / global routes ---
      if (req.method === 'GET' && route === '/api/runs') {
        const pid = projectIdOfUrl(url);
        const p = projectOfUrl(url);
        if (pid) {
          const rt = runtimes.forProject(pid);
          send(res, 200, { runs: await rt.runManager.list(), clearedGraphs: rt.clearedGraphs() });
          return;
        }
        if (p) {
          const rt = runtimes.forPath(p);
          send(res, 200, { runs: await rt.runManager.list(), clearedGraphs: rt.clearedGraphs() });
          return;
        }
        const all: RunSummary[] = [];
        for (const runtime of runtimes.allRuntimes()) {
          all.push(...(await runtime.runManager.list()));
        }
        all.sort((a, b) => b.createdAt - a.createdAt);
        send(res, 200, { runs: all, clearedGraphs: {} });
        return;
      }

      if (req.method === 'POST' && route === '/api/runs/clear') {
        const body = (await readOptionalJson(req)) as { projectId?: unknown; project?: unknown; graphPath?: unknown } | null;
        const pid = projectIdOfBody(body) ?? projectIdOfUrl(url);
        const p = projectOfBody(body) ?? projectOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(p ?? projectDir());
        if (pid) runtime.leases.assertCanWrite(clientIdOf(req));
        const graphPath =
          typeof body?.graphPath === 'string' && body.graphPath.trim() ? body.graphPath.trim() : 'main.wg.json';
        const clearedAt = await runtime.markCleared(graphPath);
        send(res, 200, { clearedAt, graphPath, clearedGraphs: runtime.clearedGraphs() });
        return;
      }

      if (req.method === 'POST' && route === '/api/runs') {
        const body = await readJson(req);
        const pid = projectIdOfBody(body) ?? projectIdOfUrl(url);
        const p = projectOfBody(body) ?? projectOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(p ?? projectDir());
        await startRunInRuntime(runtime, body, res);
        return;
      }

      const runRoute =
        /^\/api\/runs\/([^/]+)(?:\/(events|checkpoints|result|pause|resume|step|layer|stop|retry))?$/.exec(route);
      if (runRoute) {
        const id = decodeURIComponent(runRoute[1]);
        const action = runRoute[2];
        const found = await runtimes.resolveRun(id, {
          projectId: projectIdOfUrl(url),
          project: projectOfUrl(url),
        });
        if (!found) {
          send(res, 404, { error: `不存在运行：${id}` });
          return;
        }
        if (await handleRunActionOrRead(req, res, url, found.runtime, id, action)) return;
      }

      if (req.method === 'GET' && route === '/api/weights') {
        send(res, 200, { files: listWeightFiles(projectOfUrl(url)) });
        return;
      }

      if (req.method === 'GET' && route === '/api/kinds') {
        const pid = projectIdOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(projectOfUrl(url) ?? projectDir());
        await handleKindsList(runtime, res);
        return;
      }

      const kindViewRoute = /^\/api\/kinds\/([^/]+)\/view\.js$/.exec(route);
      if (req.method === 'GET' && kindViewRoute) {
        const pid = projectIdOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(projectOfUrl(url) ?? projectDir());
        await handleKindView(runtime, decodeURIComponent(kindViewRoute[1]), url, res);
        return;
      }

      const kindTestRoute = /^\/api\/kinds\/([^/]+)\/test$/.exec(route);
      if (req.method === 'POST' && kindTestRoute) {
        const pid = projectIdOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(projectOfUrl(url) ?? projectDir());
        await handleKindTest(runtime, decodeURIComponent(kindTestRoute[1]), req, res);
        return;
      }

      if (req.method === 'GET' && route === '/api/project') {
        send(res, 200, projectState(projectOfUrl(url)));
        return;
      }

      if (req.method === 'GET' && route === '/api/project/events') {
        streamProjectEvents(req, res, projectOfUrl(url));
        return;
      }

      if (req.method === 'POST' && route === '/api/project/open') {
        const body = (await readJson(req)) as { path?: unknown } | null;
        const dir = typeof body?.path === 'string' ? body.path : '';
        if (!dir) {
          send(res, 400, { error: '缺少文件夹路径' });
          return;
        }
        const state = openProject(dir);
        await runtimes.forPath(state.path).reloadKinds();
        send(res, 200, state);
        return;
      }

      if (req.method === 'GET' && route === '/api/example') {
        send(res, 200, { path: examplePath(url.searchParams.get('name') ?? '') });
        return;
      }

      if (req.method === 'POST' && route === '/api/project/close') {
        const rawBody = await readBody(req);
        let target: string | undefined;
        if (rawBody.trim() !== '') {
          try {
            target = projectOfBody(JSON.parse(rawBody));
          } catch {
            send(res, 400, { error: '请求体不是有效的 JSON' });
            return;
          }
        }
        const closing = target ? projectDir(target) : projectDir();
        closeProject(target);
        if (closing) runtimes.forPath(closing).kindsRegistry().clear();
        send(res, 200, projectState());
        return;
      }

      if (req.method === 'POST' && route === '/api/project/pick') {
        send(res, 200, { path: await pickFolder() });
        return;
      }

      if (req.method === 'GET' && route === '/api/project/graph') {
        const graphPath = requireGraphPath(url);
        const project = projectOfUrl(url);
        send(res, 200, {
          path: graphPath,
          document: readGraph(graphPath, project),
          layout: readLayout(graphPath, project),
        });
        return;
      }

      if (req.method === 'GET' && route === '/api/project/interfaces') {
        send(res, 200, { graphs: listInterfaces(projectOfUrl(url)) });
        return;
      }

      if (req.method === 'GET' && route === '/api/project/graphs') {
        send(res, 200, { graphs: readAllGraphs(projectOfUrl(url)) });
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
        const targetProject = projectOfBody(body) ?? projectDir() ?? undefined;
        if (!targetProject) {
          send(res, 409, { error: '没有打开项目文件夹' });
          return;
        }
        saveGraph(body.path, body.document, body.layout, targetProject, clientIdOf(req));
        if (body.path === 'main.wg.json') runtimes.forPath(targetProject).syncTriggers();
        send(res, 200, { saved: true, path: body.path });
        return;
      }

      if (req.method === 'DELETE' && route === '/api/project/graph') {
        const graphPath = requireGraphPath(url);
        deleteGraph(graphPath, projectOfUrl(url), clientIdOf(req));
        send(res, 200, { deleted: true, path: graphPath });
        return;
      }

      if (route === '/api/project/mode') {
        const pid = projectIdOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(projectOfUrl(url) ?? projectDir());
        if (req.method === 'GET') {
          send(res, 200, {
            mode: runtime.mode,
            ...(runtime.sessionRunId ? { sessionRunId: runtime.sessionRunId } : {}),
          });
          return;
        }
        if (req.method === 'POST') {
          const body = (await readJson(req)) as { mode?: unknown; projectId?: unknown; project?: unknown; graph?: unknown } | null;
          const targetPid = projectIdOfBody(body) ?? pid;
          const targetP = projectOfBody(body) ?? projectOfUrl(url) ?? projectDir();
          const targetRuntime = targetPid ? runtimes.forProject(targetPid) : runtimes.forPath(targetP);
          if (targetPid) targetRuntime.leases.assertCanWrite(clientIdOf(req));
          if (body?.mode !== 'edit' && body?.mode !== 'run') {
            send(res, 400, { error: 'mode 只能是 edit 或 run' });
            return;
          }
          if (body.mode === 'run') {
            const result = await targetRuntime.enterRunMode(graphOfBody(body.graph));
            send(res, 200, { mode: result.mode, run: summaryOfRun(result.run) });
          } else {
            const result = await targetRuntime.enterEditMode();
            send(res, 200, { mode: result.mode, ...(result.run ? { run: summaryOfRun(result.run) } : {}) });
          }
          return;
        }
      }

      const adHocHook = /^\/api\/hooks\/([^/]+)$/.exec(route);
      if (adHocHook) {
        const pid = projectIdOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(projectOfUrl(url) ?? projectDir());
        await handleWebhookTrigger(req, res, url, runtime, decodeURIComponent(adHocHook[1]));
        return;
      }

      if (req.method === 'POST' && (route === '/api/run' || route === '/api/test')) {
        const body = await readJson(req);
        const graph = graphOfBody(body);
        if (!graph) {
          send(res, 400, { error: '请求体不是有效的 work-graph 文档' });
          return;
        }
        const pid = projectIdOfUrl(url);
        const runtime = pid ? runtimes.forProject(pid) : runtimes.forPath(projectOfUrl(url) ?? projectDir());
        send(res, 200, await runToResult(runtime, route === '/api/test' ? 'test' : 'play', graph));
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
}
