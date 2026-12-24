import type { IncomingMessage, ServerResponse } from 'node:http';
import { RunManager, type GraphRecord, type RunEvent, type RunMode, type RunTrigger, type Value } from '../engine';
import { toRunResult } from './evaluate';
import { serializeKind } from './kinds';
import { runProgress } from './progress';
import { onProjectChange, onProjectSnapshot } from './project';
import type { ProjectRuntime } from './runtime';
import type { SecretStore } from './secretStore';
import { graphOfBody, readBody, readJson, send } from './httpUtils';

export async function runToResult(runtime: ProjectRuntime, mode: RunMode, graph: GraphRecord) {
  await runtime.reloadKinds();
  const started = await runtime.runManager.start(mode, graph, { host: runtime.host() });
  const done = await runtime.runManager.wait(started.id);
  if (!done) throw new Error('运行记录丢失');
  const hasNodes = done.report && Object.keys(done.report.nodes).length > 0;
  if (done.status === 'failed' && !hasNodes) throw new Error(done.error?.message ?? '运行失败');
  if (!done.report) throw new Error(done.error?.message ?? '运行没有结果');
  return toRunResult(done.report);
}

// SSE stream for one run. Existing events are replayed first, then live events follow until run.finished.
// When `streamProgress` is true, full `RunProgressView` snapshots are pushed as `event: progress` so clients need zero
// follow-up `GET /result` round-trips while following a run.
async function followRunEvents(
  req: IncomingMessage,
  res: ServerResponse,
  runs: RunManager,
  id: string,
  after: number,
  streamProgress = false,
): Promise<void> {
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
  let pushing = false;
  let pushAgain = false;
  let lastProgressJson = '';
  const buffered: RunEvent[] = [];
  const write = (event: RunEvent) => {
    if (!ended) res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    cleanup();
    res.end();
  };
  const pushProgress = async () => {
    if (ended) return;
    if (pushing) {
      pushAgain = true;
      return;
    }
    pushing = true;
    try {
      do {
        pushAgain = false;
        const progress = await runProgress(runs, id);
        if (!progress || ended) {
          finish();
          return;
        }
        const json = JSON.stringify(progress);
        if (json !== lastProgressJson) {
          lastProgressJson = json;
          res.write(`event: progress\ndata: ${json}\n\n`);
        }
        const status = progress.run.status;
        if (status === 'succeeded' || status === 'failed' || status === 'stopped' || progress.error) {
          finish();
          return;
        }
      } while (pushAgain && !ended);
    } finally {
      pushing = false;
    }
  };
  const onEvent = (event: RunEvent) => {
    if (streamProgress) {
      if (event.seq <= lastSeq) return;
      lastSeq = event.seq;
      void pushProgress();
      return;
    }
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
  if (runs.isActive(id)) {
    void runs.wait(id).then(
      () => (streamProgress ? void pushProgress() : finish()),
      () => (streamProgress ? void pushProgress() : finish()),
    );
  }

  if (streamProgress) {
    await pushProgress();
    return;
  }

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

export async function startRunInRuntime(runtime: ProjectRuntime, body: unknown, res: ServerResponse): Promise<void> {
  const payload = body as {
    mode?: unknown;
    graph?: unknown;
    paused?: unknown;
    baseRunId?: unknown;
    graphPath?: unknown;
    sessionId?: unknown;
    retryFailed?: unknown;
    trigger?: unknown;
  } | null;
  if (payload?.mode !== undefined && payload.mode !== 'play' && payload.mode !== 'test') {
    send(res, 400, { error: 'mode 只能是 play 或 test' });
    return;
  }
  if (payload?.baseRunId !== undefined && typeof payload.baseRunId !== 'string') {
    send(res, 400, { error: 'baseRunId 必须是字符串' });
    return;
  }
  if (payload?.sessionId !== undefined && typeof payload.sessionId !== 'string') {
    send(res, 400, { error: 'sessionId 必须是字符串' });
    return;
  }
  if (payload?.graphPath !== undefined && typeof payload.graphPath !== 'string') {
    send(res, 400, { error: 'graphPath 必须是字符串' });
    return;
  }
  let trigger: RunTrigger | undefined;
  if (payload?.trigger !== undefined) {
    const raw = payload.trigger as { nodeId?: unknown; payload?: unknown } | null;
    if (typeof raw !== 'object' || raw === null || typeof raw.nodeId !== 'string' || !raw.nodeId.trim()) {
      send(res, 400, { error: 'trigger 必须包含有效的 nodeId' });
      return;
    }
    trigger = {
      nodeId: raw.nodeId.trim(),
      ...(raw.payload !== undefined ? { payload: raw.payload as Value } : {}),
    };
  }
  const graph = graphOfBody(payload?.graph);
  if (!graph) {
    send(res, 400, { error: '缺少有效的 graph' });
    return;
  }
  const sessionId = typeof payload?.sessionId === 'string' && payload.sessionId.trim() ? payload.sessionId.trim() : undefined;
  const retryFailed = payload?.retryFailed === true;
  await runtime.reloadKinds();
  if (sessionId) {
    const { run } = await runtime.runManager.dispatchInSession(sessionId, graph, {
      paused: payload?.paused === true,
      host: runtime.host(),
      ...(retryFailed ? { retryFailed: true } : {}),
      ...(trigger ? { trigger } : {}),
    });
    send(res, 200, { run });
    return;
  }
  const baseRunId = typeof payload?.baseRunId === 'string' && payload.baseRunId ? payload.baseRunId : undefined;
  const graphPath = typeof payload?.graphPath === 'string' && payload.graphPath.trim() ? payload.graphPath.trim() : undefined;
  const run = await runtime.runManager.start(payload?.mode === 'test' ? 'test' : 'play', graph, {
    paused: payload?.paused === true,
    host: runtime.host(),
    ...(baseRunId ? { baseRunId } : {}),
    ...(graphPath ? { graphPath } : {}),
    ...(retryFailed ? { retryFailed: true } : {}),
    ...(trigger ? { trigger } : {}),
  });
  runtime.notifyRunStarted(run);
  send(res, 200, { run });
}

export async function handleRunActionOrRead(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  runtime: ProjectRuntime,
  id: string,
  action: string | undefined,
): Promise<boolean> {
  const runs = runtime.runManager;
  if (req.method === 'GET' && !action) {
    const run = await runs.get(id);
    if (!run) {
      send(res, 404, { error: `不存在运行：${id}` });
      return true;
    }
    send(res, 200, { run });
    return true;
  }
  if (req.method === 'GET' && action === 'checkpoints') {
    const run = await runs.get(id);
    if (!run) {
      send(res, 404, { error: `不存在运行：${id}` });
      return true;
    }
    send(res, 200, { checkpoints: await runs.listCheckpoints(id) });
    return true;
  }
  if (req.method === 'GET' && action === 'result') {
    const progress = await runProgress(runs, id);
    if (!progress) {
      send(res, 404, { error: `不存在运行：${id}` });
      return true;
    }
    send(res, 200, progress);
    return true;
  }
  if (req.method === 'GET' && action === 'events') {
    const resumeAfter = Number(req.headers['last-event-id'] ?? 0) || 0;
    const after = Math.max(0, Number(url.searchParams.get('after') ?? '0') || 0, resumeAfter);
    if (url.searchParams.get('follow') === '1') {
      await followRunEvents(req, res, runs, id, after, url.searchParams.get('progress') === '1');
      return true;
    }
    const run = await runs.get(id);
    if (!run) {
      send(res, 404, { error: `不存在运行：${id}` });
      return true;
    }
    send(res, 200, { run, events: await runs.events(id, after) });
    return true;
  }
  if (req.method === 'POST' && action) {
    if (action === 'retry') await runtime.reloadKinds();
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
                : await runs.retry(id, runtime.host());
    if (action === 'retry') runtime.notifyRunStarted(run);
    send(res, 200, { run });
    return true;
  }
  return false;
}

export async function handleKindsList(runtime: ProjectRuntime, res: ServerResponse): Promise<void> {
  await runtime.reloadKinds();
  const snap = runtime.kindsRegistry().current();
  send(res, 200, {
    kinds: runtime.host().kinds.map(serializeKind),
    projectKinds: snap.entries.map((e) => e.info),
    errors: snap.errors,
  });
}

export async function handleKindView(
  runtime: ProjectRuntime,
  type: string,
  url: URL,
  res: ServerResponse,
): Promise<void> {
  await runtime.reloadKinds();
  const { hash, code } = await runtime.kindsRegistry().compiledView(type);
  res.writeHead(200, {
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': url.searchParams.get('v') === hash ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(code);
}

export async function handleKindTest(
  runtime: ProjectRuntime,
  type: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  await runtime.reloadKinds();
  const rawBody = await readBody(req);
  let cases: unknown;
  if (rawBody.trim() !== '') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      send(res, 400, { error: '请求体不是有效的 JSON' });
      return;
    }
    if (typeof parsed === 'object' && parsed !== null && 'cases' in parsed) {
      cases = (parsed as { cases: unknown }).cases;
    }
  }
  send(res, 200, await runtime.kindsRegistry().testKind(type, cases));
}

export function streamProjectEvents(
  req: IncomingMessage,
  res: ServerResponse,
  repoDir?: string | null,
  runtime?: ProjectRuntime,
): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  if (runtime) {
    res.write(`event: lease\ndata: ${JSON.stringify({ type: 'lease.snapshot', lease: runtime.leases.snapshot() })}\n\n`);
    res.write(`event: run\ndata: ${JSON.stringify({ type: 'project.mode', mode: runtime.mode })}\n\n`);
  }
  const ping = setInterval(() => res.write(': ping\n\n'), 30_000);
  const offSnapshot = onProjectSnapshot((ev) => res.write(`event: graph\ndata: ${JSON.stringify(ev)}\n\n`), repoDir);
  const off = onProjectChange((changed) => {
    if (changed === '__kinds__') res.write(`data: ${changed}\n\n`);
  }, repoDir);
  const offLease = runtime
    ? runtime.leases.subscribe((event) => res.write(`event: lease\ndata: ${JSON.stringify(event)}\n\n`))
    : () => {};
  const offRuns = runtime
    ? runtime.subscribeRuns((event) => res.write(`event: run\ndata: ${JSON.stringify(event)}\n\n`))
    : () => {};
  req.on('close', () => {
    clearInterval(ping);
    offSnapshot();
    off();
    offLease();
    offRuns();
  });
}

export async function handleSecretsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  sub: string,
  store: SecretStore,
  assertWrite?: () => void,
): Promise<boolean> {
  if (sub === 'secrets') {
    if (req.method === 'GET') {
      send(res, 200, { keys: store.listKeys() });
      return true;
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      assertWrite?.();
      const body = (await readJson(req)) as { key?: unknown; value?: unknown; secrets?: unknown } | null;
      if (body && typeof body.secrets === 'object' && body.secrets !== null && !Array.isArray(body.secrets)) {
        await store.setMany(body.secrets as Record<string, string>);
      } else if (typeof body?.key === 'string' && typeof body.value === 'string') {
        await store.set(body.key, body.value);
      } else {
        send(res, 400, { error: '请提供 { secrets: { key: value } } 或 { key, value }' });
        return true;
      }
      send(res, 200, { keys: store.listKeys() });
      return true;
    }
  }
  const secretDel = /^secrets\/([^/]+)$/.exec(sub);
  if (req.method === 'DELETE' && secretDel) {
    assertWrite?.();
    const deleted = await store.delete(decodeURIComponent(secretDel[1]));
    send(res, 200, { deleted, keys: store.listKeys() });
    return true;
  }
  return false;
}
