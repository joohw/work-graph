import type { IncomingMessage, ServerResponse } from 'node:http';
import { Fault, numberOf, type GraphRecord, type RunRecord } from '../engine';
import { graphOfBody, readBody, send } from './httpUtils';
import { readGraph } from './project';
import type { ProjectRuntime } from './runtime';

export type ProjectMode = 'edit' | 'run';

const MIN_INTERVAL_SEC = 1;
const MAX_INTERVAL_SEC = 86_400;

function clampIntervalSec(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : Number(raw);
  if (!Number.isFinite(n)) return 60;
  return Math.max(MIN_INTERVAL_SEC, Math.min(MAX_INTERVAL_SEC, Math.round(n)));
}

function readMainGraph(runtime: ProjectRuntime): GraphRecord | undefined {
  if (!runtime.repoDir) return undefined;
  try {
    return graphOfBody(readGraph('main.wg.json', runtime.repoDir));
  } catch {
    return undefined;
  }
}

export async function startTriggeredRun(
  runtime: ProjectRuntime,
  nodeId: string,
  payload: string,
  wait = false,
): Promise<RunRecord> {
  const graph = readMainGraph(runtime);
  if (!graph) {
    throw new Fault('trigger.no_graph', '找不到可运行的主图 main.wg.json');
  }
  const session = await runtime.ensureSessionRun(graph, 'main.wg.json');
  await runtime.reloadKinds();
  const { run, done } = await runtime.runManager.dispatchInSession(session.id, graph, {
    host: runtime.host(),
    trigger: { nodeId, payload },
  });
  if (wait) return done;
  return run;
}

// Manages recurring Timer Trigger intervals for one ProjectRuntime while it is in `run` mode.
export class TimerScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly inFlight = new Set<string>();
  private tickCount = 0;
  private disposed = false;

  constructor(
    private readonly runtime: ProjectRuntime,
    private readonly now: () => number = () => Date.now(),
  ) {}

  stop(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.inFlight.clear();
  }

  sync(mode: ProjectMode): void {
    this.stop();
    if (this.disposed || mode !== 'run') return;
    const graph = readMainGraph(this.runtime);
    if (!graph) return;
    for (const node of graph.nodes) {
      if (node.type !== 'triggerTimer') continue;
      const data = node.data ?? {};
      if (data.enabled === false) continue;
      const intervalSec = clampIntervalSec(numberOf(data, 'intervalSec', 60));
      const handle = setInterval(() => {
        void this.fire(node.id, intervalSec);
      }, intervalSec * 1000);
      handle.unref?.();
      this.timers.set(node.id, handle);
    }
  }

  private async fire(nodeId: string, intervalSec: number): Promise<void> {
    if (this.disposed || this.runtime.mode !== 'run') return;
    if (this.inFlight.has(nodeId)) return;
    this.inFlight.add(nodeId);
    try {
      const ts = this.now();
      const payload = JSON.stringify({
        type: 'timer',
        nodeId,
        intervalSec,
        tick: ++this.tickCount,
        timestamp: ts,
        firedAt: new Date(ts).toISOString(),
      });
      await startTriggeredRun(this.runtime, nodeId, payload);
    } catch {
      // Errors inside triggered runs are persisted on the RunRecord itself.
    } finally {
      this.inFlight.delete(nodeId);
    }
  }
}

export async function handleWebhookTrigger(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  runtime: ProjectRuntime,
  nodeId: string,
): Promise<void> {
  if (runtime.mode !== 'run') {
    throw new Fault('trigger.edit_mode', '项目当前处于编辑模式，Webhook 触发已暂停');
  }
  const graph = readMainGraph(runtime);
  const node = graph?.nodes.find((n) => n.id === nodeId && n.type === 'triggerWebhook');
  if (!node) {
    throw new Fault('trigger.not_found', `未找到 Webhook 触发节点：${nodeId}`);
  }
  const expectedToken = typeof node.data?.token === 'string' ? node.data.token.trim() : '';
  if (expectedToken) {
    const headerToken = req.headers['x-wg-webhook-token'];
    const actualToken = (Array.isArray(headerToken) ? headerToken[0] : headerToken) ?? url.searchParams.get('token') ?? '';
    if (actualToken !== expectedToken) {
      throw new Fault('trigger.unauthorized', 'Webhook Token 无效');
    }
  }

  const rawBody = await readBody(req);
  let parsedBody: unknown = rawBody;
  if (rawBody.trim()) {
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      parsedBody = rawBody;
    }
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.toLowerCase() === 'x-wg-webhook-token' || key.toLowerCase() === 'authorization') continue;
    if (typeof value === 'string') headers[key] = value;
    else if (Array.isArray(value)) headers[key] = value.join(', ');
  }
  const query: Record<string, string> = {};
  for (const [k, v] of url.searchParams.entries()) {
    if (k === 'token' || k === 'wait') continue;
    query[k] = v;
  }

  const payload = JSON.stringify({
    type: 'webhook',
    nodeId,
    method: req.method ?? 'POST',
    query,
    headers,
    body: parsedBody,
    receivedAt: new Date().toISOString(),
  });

  const wait = url.searchParams.get('wait') === '1' || url.searchParams.get('wait') === 'true';
  const run = await startTriggeredRun(runtime, nodeId, payload, wait);
  send(res, wait ? 200 : 202, {
    ok: true,
    runId: run.id,
    status: run.status,
    ...(wait && run.report ? { report: run.report } : {}),
  });
}
