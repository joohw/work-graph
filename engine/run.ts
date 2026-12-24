import { isGraphRecord } from './blocks';
import { contextFor } from './context';
import { collectModules, dirtyBetween, hostWithModules, seedReport } from './dirty';
import { newId } from './document';
import { layersOf, runGraph, type BaseReuse } from './graph';
import { redactFaultInfo, redactText, type ExecutionIsolation } from './isolation';
import { kindOf, type KindSpec } from './registry';
import type { StateScope, StateValue } from './state';
import {
  Fault,
  keyOf,
  messageOf,
  type ConnectorRuntime,
  type Context,
  type FaultInfo,
  type GraphRecord,
  type Host,
  type Result,
  type RunControl,
  type RunMode,
  type RunReport,
  type RunTrigger,
  type Value,
} from './types';

export type RunStatus = 'pending' | 'running' | 'paused' | 'stopping' | 'stopped' | 'succeeded' | 'failed';

export type RunEventType = 'run.state' | 'node.state' | 'port.state' | 'checkpoint.saved' | 'run.finished';

export interface RunEvent {
  seq: number;
  runId: string;
  type: RunEventType;
  at: number;
  data: Record<string, unknown>;
}

export interface KindVersionInfo {
  version?: number | string;
  hash?: string;
}

// The persisted form of one run. `graph` and `modules` are a snapshot taken when the run was created: later edits to
// the project do not change a run, and retries or incremental runs compare against the exact AST snapshot.
export interface RunRecord {
  id: string;
  mode: RunMode;
  status: RunStatus;
  graphPath?: string;
  graph: GraphRecord;
  modules?: Record<string, GraphRecord>;
  kinds?: Record<string, KindVersionInfo>;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  error?: FaultInfo;
  report?: RunReport;
  seq: number;
  retryOf?: string;
  baseRunId?: string;
  trigger?: RunTrigger;
}

export interface RunSummary {
  id: string;
  mode: RunMode;
  status: RunStatus;
  graphPath?: string;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  seq: number;
  error?: FaultInfo;
  retryOf?: string;
  baseRunId?: string;
}

// A reference to a persisted state namespace at one revision. A checkpoint records these references instead of
// copying state, so state retention/TTL stays owned by the StateStore.
export interface StateReference {
  scope: StateScope;
  namespace: string;
  revision: number;
}

export interface RunCheckpoint {
  id: string;
  runId: string;
  createdAt: number;
  label?: string;
  nodeId?: string;
  path?: string[];
  states: StateReference[];
  data?: StateValue;
}

export interface CheckpointInput {
  label?: string;
  nodeId?: string;
  path?: readonly string[];
  states?: readonly StateReference[];
  data?: StateValue;
}

export interface RunStore {
  save(run: RunRecord): Promise<void>;
  load(id: string): Promise<RunRecord | undefined>;
  list(): Promise<RunRecord[]>;
  append(event: RunEvent): Promise<void>;
  events(runId: string, afterSeq?: number): Promise<RunEvent[]>;
  saveCheckpoint(checkpoint: RunCheckpoint): Promise<void>;
  listCheckpoints(runId: string): Promise<RunCheckpoint[]>;
}

export type RunListener = (event: RunEvent) => void;

export interface RunManagerOptions {
  store: RunStore;
  host: Host;
  connector?: ConnectorRuntime;
  isolation?: ExecutionIsolation | (() => ExecutionIsolation | undefined);
  now?: () => number;
}

export interface StartOptions {
  runId?: string;
  retryOf?: string;
  graphPath?: string;
  // Previous run whose settled results should be reused for nodes unaffected by edits since that run.
  baseRunId?: string;
  // Pre-captured subgraph modules (used by retry); collected from the host when omitted.
  modules?: Record<string, GraphRecord>;
  // Optional per-run host override (for multi-project servers); defaults to the manager's host.
  host?: Host;
  // Optional per-run isolation override (cwd, env, isolateEnv, redact).
  isolation?: ExecutionIsolation;
  // Start holding before the first node, so the run is advanced by step or layer commands.
  paused?: boolean;
  // Run only from one trigger node downward, optionally supplying a payload for trigger nodes.
  trigger?: RunTrigger;
  // Recompute failed/blocked nodes (and their downstream) from `baseRunId` even without graph edits.
  retryFailed?: boolean;
}

const TERMINAL: ReadonlySet<RunStatus> = new Set<RunStatus>(['stopped', 'succeeded', 'failed']);
const ACTIVE: ReadonlySet<RunStatus> = new Set<RunStatus>(['pending', 'running', 'paused', 'stopping']);

export function isTerminalRun(status: RunStatus): boolean {
  return TERMINAL.has(status);
}

// A simple in-memory store, useful for tests and for callers that do not need persistence.
export class MemoryRunStore implements RunStore {
  private readonly runs = new Map<string, RunRecord>();
  private readonly logs = new Map<string, RunEvent[]>();
  private readonly checkpoints = new Map<string, RunCheckpoint[]>();

  async save(run: RunRecord): Promise<void> {
    this.runs.set(run.id, structuredClone(run));
  }

  async load(id: string): Promise<RunRecord | undefined> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : undefined;
  }

  async list(): Promise<RunRecord[]> {
    return [...this.runs.values()].map((run) => structuredClone(run));
  }

  async append(event: RunEvent): Promise<void> {
    const log = this.logs.get(event.runId) ?? [];
    log.push(structuredClone(event));
    this.logs.set(event.runId, log);
  }

  async events(runId: string, afterSeq = 0): Promise<RunEvent[]> {
    return (this.logs.get(runId) ?? []).filter((e) => e.seq > afterSeq).map((e) => structuredClone(e));
  }

  async saveCheckpoint(checkpoint: RunCheckpoint): Promise<void> {
    const list = this.checkpoints.get(checkpoint.runId) ?? [];
    list.push(structuredClone(checkpoint));
    this.checkpoints.set(checkpoint.runId, list);
  }

  async listCheckpoints(runId: string): Promise<RunCheckpoint[]> {
    return (this.checkpoints.get(runId) ?? []).map((cp) => structuredClone(cp));
  }
}

// Gates node starts. The nodes of one layer reach the gate together, in id order. Pausing holds every node that has not
// started yet; nodes already running finish. A node step lets one top-level node run, with the nodes of its block, and
// holds its layer siblings; a layer step lets the nodes of one layer run and holds at the first node of the next. Cancel
// aborts the current signal and wakes any waiter so it can throw run.cancelled.
class RunGate {
  readonly controller = new AbortController();
  private paused = false;
  // Top-level nodes a node step may still start. Infinite when the run is not stepping.
  private budget = Number.POSITIVE_INFINITY;
  // The layer a layer step is running, set by its first node. Undefined when the run is not stepping by layer.
  private layer: { rank?: number } | undefined;
  private waiters: Array<() => void> = [];

  constructor(
    private readonly layers: ReadonlyMap<string, number>,
    private readonly onAutoPause: () => void,
  ) {}

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.budget = Number.POSITIVE_INFINITY;
    this.layer = undefined;
    this.release();
  }

  step(): void {
    this.paused = false;
    this.budget = 1;
    this.layer = undefined;
    this.release();
  }

  stepLayer(): void {
    this.paused = false;
    this.budget = Number.POSITIVE_INFINITY;
    this.layer = {};
    this.release();
  }

  cancel(): void {
    this.paused = false;
    this.budget = Number.POSITIVE_INFINITY;
    this.layer = undefined;
    this.controller.abort();
    this.release();
  }

  async beforeNode(id: string, path: readonly string[]): Promise<void> {
    for (;;) {
      if (this.controller.signal.aborted) throw new Fault('run.cancelled', '运行已停止');
      if (!this.paused) {
        // Nodes inside a block belong to their block's step; only a pause holds them.
        if (path.length > 0) return;
        if (this.layer) {
          const layer = this.layers.get(id) ?? 0;
          this.layer.rank ??= layer;
          if (layer === this.layer.rank) return;
          this.layer = undefined;
          this.paused = true;
          this.onAutoPause();
        } else if (this.budget > 0) {
          if (this.budget !== Number.POSITIVE_INFINITY) this.budget -= 1;
          return;
        }
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }

  afterNode(path: readonly string[]): void {
    if (path.length > 0 || this.layer) return;
    if (this.budget === 0) {
      this.paused = true;
      this.onAutoPause();
    }
  }

  private release(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve();
  }
}

interface ActiveRun {
  record: RunRecord;
  host: Host;
  isolation?: ExecutionIsolation;
  base?: BaseReuse;
  gate: RunGate;
  chain: Promise<void>;
  done: Promise<void>;
  resolveDone: () => void;
  finished: boolean;
  storeError?: unknown;
  // Keys of the nodes executing right now. A node leaves the set when it has settled.
  running: Set<string>;
  isSession?: boolean;
  passActive?: boolean;
  passQueue?: Promise<RunRecord>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function faultInfo(err: unknown): FaultInfo {
  if (err instanceof Fault) {
    return {
      code: err.code,
      message: err.message,
      ...(err.line !== undefined ? { line: err.line } : {}),
    };
  }
  return { code: 'run.failed', message: messageOf(err) };
}

// The error of a run whose event log could not be written. Its settled results are still saved in the record.
export const RUN_STORE_FAILED = 'run.store.failed';

function storeFailure(err: unknown): FaultInfo {
  return { code: RUN_STORE_FAILED, message: `运行记录无法写入：${messageOf(err)}` };
}

function summaryOf(value: Value): number | string {
  if (typeof value === 'number' || typeof value === 'string') return value;
  return `${value.length}×${value[0]?.length ?? 0}`;
}

function nodeEventData(result: Result): Record<string, unknown> {
  return {
    nodeId: result.ref.nodeId,
    path: result.ref.path,
    state: result.state,
    ...(result.elapsedMs !== undefined ? { elapsedMs: result.elapsedMs } : {}),
    ...(result.value !== undefined ? { value: summaryOf(result.value) } : {}),
    ...(result.error ? { error: result.error } : {}),
    ...(result.rootCause ? { rootCause: result.rootCause } : {}),
    ...(result.blockedBy ? { blockedBy: result.blockedBy } : {}),
  };
}

export function summaryOfRun(run: RunRecord): RunSummary {
  return {
    id: run.id,
    mode: run.mode,
    status: run.status,
    ...(run.graphPath ? { graphPath: run.graphPath } : {}),
    createdAt: run.createdAt,
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
    seq: run.seq,
    ...(run.error ? { error: run.error } : {}),
    ...(run.retryOf ? { retryOf: run.retryOf } : {}),
    ...(run.baseRunId ? { baseRunId: run.baseRunId } : {}),
  };
}

// Owns the live lifecycle of runs and persists their records and events. The engine stays stateless; this class is
// the runtime layer around it. Control methods (pause/resume/step/stop) only apply to runs still active in this
// process. A run interrupted by a process restart is marked stopped by `recover`.
export class RunManager {
  private readonly store: RunStore;
  private readonly host: Host;
  private readonly connector?: ConnectorRuntime;
  private readonly isolation?: ExecutionIsolation | (() => ExecutionIsolation | undefined);
  private readonly now: () => number;
  private readonly active = new Map<string, ActiveRun>();
  private readonly listeners = new Map<string, Set<RunListener>>();

  constructor(options: RunManagerOptions) {
    this.store = options.store;
    this.host = options.host;
    this.connector = options.connector;
    this.isolation = options.isolation;
    this.now = options.now ?? (() => Date.now());
  }

  private resolveIsolation(override?: ExecutionIsolation): ExecutionIsolation | undefined {
    const base = typeof this.isolation === 'function' ? this.isolation() : this.isolation;
    if (!base) return override;
    if (!override) return base;
    return {
      ...base,
      ...override,
      ...(base.env || override.env ? { env: { ...base.env, ...override.env } } : {}),
      ...(base.redact || override.redact ? { redact: [...(base.redact ?? []), ...(override.redact ?? [])] } : {}),
    };
  }

  async start(mode: RunMode, graph: GraphRecord, options: StartOptions = {}): Promise<RunRecord> {
    const id = options.runId ?? newId('run');
    if (this.active.has(id) || (await this.store.load(id))) {
      throw new Fault('run.exists', `运行已存在：${id}`);
    }
    const baseHost = options.host ?? this.host;
    const graphCopy = clone(graph);
    const snap = options.modules
      ? { modules: clone(options.modules), errors: {} as Record<string, string> }
      : collectModules(graphCopy, (p) => baseHost.readModule(p));
    const hasModules = Object.keys(snap.modules).length > 0;

    let base: BaseReuse | undefined;
    let baseRunId: string | undefined;
    let initialReport: RunReport | undefined;
    if (options.baseRunId) {
      const prev = await this.get(options.baseRunId);
      if (prev && prev.mode === mode && prev.report) {
        const nextTree = { graph: graphCopy, modules: snap.modules };
        const forceDirty = collectForceDirty(prev.report, options.trigger, options.retryFailed);
        const dirty = dirtyBetween({ graph: prev.graph, modules: prev.modules }, nextTree, baseHost.kinds, mode, forceDirty);
        base = { report: clone(prev.report), dirty };
        baseRunId = prev.id;
        initialReport = seedReport(base.report, dirty, nextTree, baseHost.kinds, mode);
      }
    }

    const kindVersions = collectKindVersions(graphCopy, snap.modules, baseHost.kinds);
    const record: RunRecord = {
      id,
      mode,
      status: 'pending',
      ...(options.graphPath ? { graphPath: options.graphPath } : {}),
      graph: graphCopy,
      ...(hasModules ? { modules: snap.modules } : {}),
      ...(kindVersions ? { kinds: kindVersions } : {}),
      ...(initialReport ? { report: initialReport } : {}),
      createdAt: this.now(),
      seq: 0,
      ...(options.retryOf ? { retryOf: options.retryOf } : {}),
      ...(baseRunId ? { baseRunId } : {}),
      ...(options.trigger ? { trigger: clone(options.trigger) } : {}),
    };
    await this.store.save(record);
    const runHost = hostWithModules(baseHost, snap.modules, snap.errors);
    const runIsolation = this.resolveIsolation(options.isolation);
    const active = this.createActive(record, runHost, base, runIsolation);
    active.passActive = true;
    this.active.set(id, active);
    await this.enqueue(active, 'run.state', { state: 'pending' });
    record.startedAt = this.now();
    if (options.paused) active.gate.pause();
    await this.setStatus(active, options.paused ? 'paused' : 'running');
    void this.execute(active);
    return clone(record);
  }

  // Opens one persistent Run Mode session whose single `runId` stays active until `finishSession` or `triggerExit`.
  async startSession(mode: RunMode, graph: GraphRecord, options: StartOptions = {}): Promise<RunRecord> {
    const id = options.runId ?? newId('run');
    if (this.active.has(id) || (await this.store.load(id))) {
      throw new Fault('run.exists', `运行已存在：${id}`);
    }
    const baseHost = options.host ?? this.host;
    const graphCopy = clone(graph);
    const snap = options.modules
      ? { modules: clone(options.modules), errors: {} as Record<string, string> }
      : collectModules(graphCopy, (p) => baseHost.readModule(p));
    const hasModules = Object.keys(snap.modules).length > 0;
    const kindVersions = collectKindVersions(graphCopy, snap.modules, baseHost.kinds);
    const now = this.now();
    const record: RunRecord = {
      id,
      mode,
      status: 'running',
      ...(options.graphPath ? { graphPath: options.graphPath } : {}),
      graph: graphCopy,
      ...(hasModules ? { modules: snap.modules } : {}),
      ...(kindVersions ? { kinds: kindVersions } : {}),
      report: { nodes: {}, ports: {} },
      createdAt: now,
      startedAt: now,
      seq: 0,
    };
    await this.store.save(record);
    const runHost = hostWithModules(baseHost, snap.modules, snap.errors);
    const runIsolation = this.resolveIsolation(options.isolation);
    const active = this.createActive(record, runHost, undefined, runIsolation);
    active.isSession = true;
    active.passActive = false;
    this.active.set(id, active);
    await this.enqueue(active, 'run.state', { state: 'running' });
    await this.saveRecord(active);
    return clone(record);
  }

  // Executes one pass (trigger, step, or retry) inside an open Run Mode session, keeping the session runId open.
  async dispatchInSession(
    id: string,
    graph: GraphRecord,
    options: StartOptions = {},
  ): Promise<{ run: RunRecord; done: Promise<RunRecord> }> {
    const active = await this.requireActive(id);
    if (!active.isSession || active.finished) {
      throw new Fault('run.state', `运行 ${id} 不是活跃的会话`);
    }
    const prevQueue = active.passQueue ?? Promise.resolve(active.record);
    const runPassPromise = prevQueue.catch(() => active.record).then(async () => {
      if (active.finished) throw new Fault('run.cancelled', '运行已取消');
      const baseHost = options.host ?? active.host;
      const graphCopy = clone(graph);
      const snap = options.modules
        ? { modules: clone(options.modules), errors: {} as Record<string, string> }
        : collectModules(graphCopy, (p) => baseHost.readModule(p));
      const nextTree = { graph: graphCopy, modules: snap.modules };
      const prevReport = active.record.report ?? { nodes: {}, ports: {} };
      let forceDirty = collectForceDirty(prevReport, options.trigger, options.retryFailed);
      let dirty = dirtyBetween(
        { graph: active.record.graph, modules: active.record.modules },
        nextTree,
        baseHost.kinds,
        active.record.mode,
        forceDirty,
      );
      if (options.paused && !options.trigger && !options.retryFailed && dirty.nodes.size === 0) {
        const failedOrBlocked = collectForceDirty(prevReport, undefined, true);
        forceDirty = failedOrBlocked ?? new Set(graphCopy.nodes.map((n) => n.id));
        dirty = dirtyBetween(
          { graph: active.record.graph, modules: active.record.modules },
          nextTree,
          baseHost.kinds,
          active.record.mode,
          forceDirty,
        );
      }
      const base: BaseReuse = { report: clone(prevReport), dirty };
      const seeded = seedReport(base.report, dirty, nextTree, baseHost.kinds, active.record.mode);

      active.record.graph = graphCopy;
      if (Object.keys(snap.modules).length > 0) active.record.modules = snap.modules;
      else delete active.record.modules;
      const kindVersions = collectKindVersions(graphCopy, snap.modules, baseHost.kinds);
      if (kindVersions) active.record.kinds = kindVersions;
      else delete active.record.kinds;
      active.record.report = seeded;
      if (options.trigger) active.record.trigger = clone(options.trigger);
      else delete active.record.trigger;
      delete active.record.error;

      active.host = hostWithModules(baseHost, snap.modules, snap.errors);
      active.base = base;
      active.isolation = this.resolveIsolation(options.isolation);
      active.gate = new RunGate(layersOf(graphCopy), () => {
        if (active.finished || active.record.status !== 'running') return;
        void this.setStatus(active, 'paused');
      });
      active.passActive = true;
      if (options.paused) active.gate.pause();
      await this.setStatus(active, options.paused ? 'paused' : 'running');
      await this.executeSessionPass(active);
      return clone(active.record);
    });
    active.passQueue = runPassPromise;
    return { run: clone(active.record), done: runPassPromise };
  }

  // Finalizes and persists an open Run Mode session, marking its runId ended in history.
  async finishSession(id: string, forcedStatus?: RunStatus): Promise<RunRecord> {
    const active = this.active.get(id);
    if (!active) {
      const existing = await this.store.load(id);
      if (!existing) throw new Fault('run.not_found', `不存在运行：${id}`);
      return existing;
    }
    if (active.finished) {
      await active.done;
      return (await this.store.load(id)) as RunRecord;
    }
    active.finished = true;
    if (active.passActive) {
      active.gate.cancel();
      await active.passQueue?.catch(() => undefined);
    }
    const report = (active.record.report ??= { nodes: {}, ports: {} });
    const hasFailed = Object.values(report.nodes).some((r) => r.state === 'failed');
    const finalStatus: RunStatus = forcedStatus ?? (hasFailed ? 'failed' : 'succeeded');
    await this.closeActiveRun(active, finalStatus, active.record.error);
    return (await this.store.load(id)) as RunRecord;
  }

  // The current record of a run. An active run is read from memory, so polling it does not read the record file that the
  // run is writing.
  async get(id: string): Promise<RunRecord | undefined> {
    const active = this.active.get(id);
    if (active) return clone(active.record);
    return this.store.load(id);
  }

  async list(): Promise<RunSummary[]> {
    const runs = await this.store.list();
    return runs.sort((a, b) => b.createdAt - a.createdAt).map(summaryOfRun);
  }

  async events(id: string, afterSeq = 0): Promise<RunEvent[]> {
    return this.store.events(id, afterSeq);
  }

  async listCheckpoints(id: string): Promise<RunCheckpoint[]> {
    return this.store.listCheckpoints(id);
  }

  // Keys of the nodes executing right now in an active run. Empty for a run that is not active.
  running(id: string): string[] {
    return [...(this.active.get(id)?.running ?? [])];
  }

  // Whether the run is executing in this process.
  isActive(id: string): boolean {
    return this.active.has(id);
  }

  // Whether an individual pass is currently executing inside the run (always true for non-session active runs).
  hasPass(id: string): boolean {
    const active = this.active.get(id);
    if (!active) return false;
    return active.isSession ? Boolean(active.passActive) : true;
  }

  // Records a checkpoint while the run is running or paused. State references are stored as given; the StateStore
  // remains the owner of the state and its retention.
  async addCheckpoint(id: string, input: CheckpointInput = {}): Promise<RunCheckpoint> {
    const active = await this.requireActive(id);
    if (active.record.status !== 'running' && active.record.status !== 'paused') {
      throw new Fault('run.state', `当前状态不能记录检查点：${active.record.status}`);
    }
    const checkpoint: RunCheckpoint = {
      id: newId('cp'),
      runId: id,
      createdAt: this.now(),
      states: structuredClone([...(input.states ?? [])]),
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.nodeId !== undefined ? { nodeId: input.nodeId } : {}),
      ...(input.path !== undefined ? { path: [...input.path] } : {}),
      ...(input.data !== undefined ? { data: structuredClone(input.data) } : {}),
    };
    await this.store.saveCheckpoint(checkpoint);
    await this.enqueue(active, 'checkpoint.saved', {
      checkpointId: checkpoint.id,
      ...(checkpoint.label !== undefined ? { label: checkpoint.label } : {}),
      ...(checkpoint.nodeId !== undefined ? { nodeId: checkpoint.nodeId } : {}),
      ...(checkpoint.path !== undefined ? { path: checkpoint.path } : {}),
      states: checkpoint.states,
      ...(checkpoint.data !== undefined ? { data: checkpoint.data } : {}),
    });
    return clone(checkpoint);
  }

  async wait(id: string): Promise<RunRecord | undefined> {
    const active = this.active.get(id);
    if (active) await active.done;
    return this.store.load(id);
  }

  async pause(id: string): Promise<RunRecord> {
    const active = await this.requireActive(id);
    if (active.record.status !== 'running' && active.record.status !== 'paused') {
      throw new Fault('run.state', `当前状态不能暂停：${active.record.status}`);
    }
    active.gate.pause();
    if (active.record.status !== 'paused') await this.setStatus(active, 'paused');
    return clone(active.record);
  }

  async resume(id: string): Promise<RunRecord> {
    const active = await this.requireActive(id);
    if (active.record.status !== 'paused') {
      throw new Fault('run.state', `当前状态不能继续：${active.record.status}`);
    }
    active.gate.resume();
    await this.setStatus(active, 'running');
    return clone(active.record);
  }

  async step(id: string): Promise<RunRecord> {
    const active = await this.requireActive(id);
    if (active.record.status !== 'paused') {
      throw new Fault('run.state', `当前状态不能单步：${active.record.status}`);
    }
    active.gate.step();
    await this.setStatus(active, 'running');
    return clone(active.record);
  }

  // Runs the nodes of the next layer, then pauses before the first node of the layer after it.
  async stepLayer(id: string): Promise<RunRecord> {
    const active = await this.requireActive(id);
    if (active.record.status !== 'paused') {
      throw new Fault('run.state', `当前状态不能按层单步：${active.record.status}`);
    }
    active.gate.stepLayer();
    await this.setStatus(active, 'running');
    return clone(active.record);
  }

  async stop(id: string): Promise<RunRecord> {
    const active = this.active.get(id);
    if (!active) {
      const run = await this.store.load(id);
      if (!run) throw new Fault('run.not_found', `不存在运行：${id}`);
      if (isTerminalRun(run.status)) return run;
      // A persisted active run with no live runner was interrupted (for example, the server restarted).
      run.status = 'stopped';
      run.endedAt = this.now();
      const base = await this.lastSeq(run);
      const stateSeq = base + 1;
      const finishSeq = base + 2;
      run.seq = finishSeq;
      await this.store.append({ seq: stateSeq, runId: id, type: 'run.state', at: this.now(), data: { state: 'stopped' } });
      await this.store.append({
        seq: finishSeq,
        runId: id,
        type: 'run.finished',
        at: this.now(),
        data: { ok: false, status: 'stopped' },
      });
      await this.store.save(run);
      return run;
    }
    if (active.isSession) {
      return this.finishSession(id, 'stopped');
    }
    if (active.record.status !== 'stopping') await this.setStatus(active, 'stopping');
    active.gate.cancel();
    await active.done;
    return (await this.store.load(id)) as RunRecord;
  }

  async retry(id: string, host?: Host): Promise<RunRecord> {
    const source = await this.store.load(id);
    if (!source) throw new Fault('run.not_found', `不存在运行：${id}`);
    if (!isTerminalRun(source.status)) throw new Fault('run.state', '运行尚未结束，不能重试');
    return this.start(source.mode, source.graph, {
      retryOf: id,
      ...(source.graphPath ? { graphPath: source.graphPath } : {}),
      ...(source.modules ? { modules: source.modules } : {}),
      ...(host ? { host } : {}),
    });
  }

  // The record's seq can trail the log: the record is saved at state changes, the log on every event.
  private async lastSeq(run: RunRecord): Promise<number> {
    const logged = await this.store.events(run.id);
    return Math.max(run.seq, logged.at(-1)?.seq ?? 0);
  }

  // Marks runs that were active when the previous process died as stopped. Called once on server start.
  async recover(): Promise<void> {
    const runs = await this.store.list();
    for (const run of runs) {
      if (!ACTIVE.has(run.status)) continue;
      const at = this.now();
      run.status = 'stopped';
      run.endedAt = at;
      run.error = { code: 'run.interrupted', message: '服务重启，运行已中断' };
      const base = await this.lastSeq(run);
      const stateSeq = base + 1;
      const finishSeq = base + 2;
      run.seq = finishSeq;
      await this.store.append({ seq: stateSeq, runId: run.id, type: 'run.state', at, data: { state: 'stopped' } });
      await this.store.append({
        seq: finishSeq,
        runId: run.id,
        type: 'run.finished',
        at,
        data: { ok: false, status: 'stopped', error: run.error },
      });
      await this.store.save(run);
    }
  }

  subscribe(id: string, listener: RunListener): () => void {
    let set = this.listeners.get(id);
    if (!set) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(id);
    };
  }

  private createActive(record: RunRecord, host: Host, base?: BaseReuse, isolation?: ExecutionIsolation): ActiveRun {
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    let active!: ActiveRun;
    const gate = new RunGate(layersOf(record.graph), () => {
      if (active.finished || active.record.status !== 'running') return;
      void this.setStatus(active, 'paused');
    });
    active = {
      record,
      host,
      ...(isolation ? { isolation } : {}),
      ...(base ? { base } : {}),
      gate,
      chain: Promise.resolve(),
      done,
      resolveDone,
      finished: false,
      running: new Set(),
    };
    return active;
  }

  private async requireActive(id: string): Promise<ActiveRun> {
    const active = this.active.get(id);
    if (active) return active;
    const run = await this.store.load(id);
    if (!run) throw new Fault('run.not_found', `不存在运行：${id}`);
    throw new Fault('run.not_active', `运行不在执行中：${id}`);
  }

  // Events are serialized through the chain so their persisted sequence matches the emitted order.
  private enqueue(active: ActiveRun, type: RunEventType, data: Record<string, unknown>): Promise<void> {
    const event: RunEvent = {
      seq: active.record.seq + 1,
      runId: active.record.id,
      type,
      at: this.now(),
      data,
    };
    active.record.seq = event.seq;
    active.chain = active.chain.then(async () => {
      if (active.storeError) return;
      try {
        await this.store.append(event);
        this.notify(event);
      } catch (err) {
        active.storeError ??= err;
      }
    });
    return active.chain;
  }

  private async setStatus(active: ActiveRun, status: RunStatus): Promise<void> {
    active.record.status = status;
    if (TERMINAL.has(status) && active.record.endedAt === undefined) active.record.endedAt = this.now();
    await this.enqueue(active, 'run.state', { state: status });
    await this.saveRecord(active);
  }

  // Saves the whole record after the events written so far. It happens at state changes only: the record carries the
  // report, so saving it on every event would rewrite every value of the run each time.
  private saveRecord(active: ActiveRun): Promise<void> {
    active.chain = active.chain.then(async () => {
      if (active.storeError) return;
      try {
        await this.store.save(active.record);
      } catch (err) {
        active.storeError ??= err;
      }
    });
    return active.chain;
  }

  private notify(event: RunEvent): void {
    const listeners = this.listeners.get(event.runId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // A faulty subscriber (for example a closed SSE client) must not break the run or other subscribers.
      }
    }
  }

  // A node starts executing once the gate lets it run. The start is an event, not a report entry: the node's settled
  // result replaces it in the report.
  // The start is written behind the log, not waited for: the node runs as soon as the gate lets it.
  private begin(active: ActiveRun, id: string, path: readonly string[]): void {
    const key = keyOf(path, id);
    active.running.add(key);
    void this.enqueue(active, 'node.state', { key, nodeId: id, path: [...path], state: 'running' });
  }

  private onResult(active: ActiveRun, bucket: 'nodes' | 'ports', key: string, result: Result): void {
    const secrets = active.isolation?.redact;
    const sanitized =
      secrets && secrets.length > 0 && result.error
        ? { ...result, error: redactFaultInfo(result.error, secrets) }
        : result;
    const report = (active.record.report ??= { nodes: {}, ports: {} });
    report[bucket][key] = sanitized;
    const type: RunEventType = bucket === 'nodes' ? 'node.state' : 'port.state';
    void this.enqueue(active, type, { key, ...nodeEventData(sanitized) });
  }

  private async runGraphPass(active: ActiveRun): Promise<{ status: RunStatus; error?: FaultInfo }> {
    const { record, gate } = active;
    const secrets = active.isolation?.redact;
    const control: RunControl = {
      signal: gate.controller.signal,
      beforeNode: async (id, path) => {
        await gate.beforeNode(id, path);
        this.begin(active, id, path);
      },
      afterNode: (id, path) => {
        active.running.delete(keyOf(path, id));
        gate.afterNode(path);
      },
      onNode: (key, result) => this.onResult(active, 'nodes', key, result),
      onPort: (key, result) => this.onResult(active, 'ports', key, result),
    };
    const ctx: Context = contextFor(active.host, control, {
      ...(this.connector ? { connector: this.connector } : {}),
      ...(active.isolation ? { isolation: active.isolation } : {}),
    });
    let status: RunStatus = 'succeeded';
    let error: FaultInfo | undefined;

    try {
      const report = await runGraph(record.graph, ctx, {
        mode: record.mode,
        ...(active.base ? { base: active.base } : {}),
        ...(record.trigger ? { trigger: record.trigger } : {}),
      });
      if (secrets && secrets.length > 0) {
        for (const key of Object.keys(report.nodes)) {
          const item = report.nodes[key];
          if (item?.error) report.nodes[key] = { ...item, error: redactFaultInfo(item.error, secrets) };
        }
        for (const key of Object.keys(report.ports)) {
          const item = report.ports[key];
          if (item?.error) report.ports[key] = { ...item, error: redactFaultInfo(item.error, secrets) };
        }
      }
      record.report = report;
      if (gate.controller.signal.aborted) {
        status = 'stopped';
      } else {
        const failed = Object.values(report.nodes).find((r) => r.state === 'failed');
        if (failed) {
          status = 'failed';
          error = failed.error;
        }
      }
    } catch (err) {
      if (gate.controller.signal.aborted || (err instanceof Fault && err.code === 'run.cancelled')) {
        status = 'stopped';
      } else {
        status = 'failed';
        error = redactFaultInfo(faultInfo(err), secrets);
      }
    }
    return { status, error };
  }

  private async closeActiveRun(active: ActiveRun, status: RunStatus, error?: FaultInfo): Promise<void> {
    const { record } = active;
    const secrets = active.isolation?.redact;
    await active.chain;
    record.report ??= { nodes: {}, ports: {} };
    if (error) {
      record.error = { ...error, message: redactText(error.message, secrets) };
    } else {
      delete record.error;
    }
    record.endedAt = this.now();
    active.finished = true;
    active.passActive = false;
    active.running.clear();

    if (!active.storeError) {
      await this.setStatus(active, status);
      await this.enqueue(active, 'run.finished', {
        ok: status === 'succeeded',
        status,
        ...(record.report.exitRequested ? { exitRequested: true } : {}),
        ...(record.error ? { error: record.error } : {}),
      });
      await active.chain;
    }
    if (active.storeError) {
      // The event log could not be written, so the events after the failure are dropped. The final record is still
      // saved, so the run does not stay running on disk.
      record.status = 'failed';
      record.error = storeFailure(active.storeError);
      await this.store.save(record).catch(() => undefined);
    }

    this.active.delete(record.id);
    active.resolveDone();
  }

  private async executeSessionPass(active: ActiveRun): Promise<void> {
    const { status, error } = await this.runGraphPass(active);
    active.passActive = false;
    active.running.clear();
    if (active.finished) return;
    if (status === 'failed' && error && active.record.report && !Object.values(active.record.report.nodes).some((r) => r.state === 'failed')) {
      active.record.error = error;
    } else {
      delete active.record.error;
    }
    if (active.record.report?.exitRequested) {
      await this.closeActiveRun(active, status === 'failed' ? 'failed' : 'succeeded', active.record.error);
      return;
    }
    await this.setStatus(active, 'running');
  }

  private async execute(active: ActiveRun): Promise<void> {
    const { status, error } = await this.runGraphPass(active);
    await this.closeActiveRun(active, status, error);
  }
}

function collectForceDirty(
  report: RunReport,
  trigger?: RunTrigger,
  retryFailed?: boolean,
): Set<string> | undefined {
  const out = new Set<string>();
  if (trigger) out.add(trigger.nodeId);
  if (retryFailed) {
    for (const [key, res] of Object.entries(report.nodes)) {
      if (res.state === 'failed' || res.state === 'blocked') out.add(key.split('/')[0]);
    }
    for (const [key, res] of Object.entries(report.ports)) {
      if (res.state === 'failed' || res.state === 'blocked') out.add(key.split(':')[0].split('/')[0]);
    }
  }
  return out.size > 0 ? out : undefined;
}

function collectKindVersions(
  graph: GraphRecord,
  modules: Record<string, GraphRecord>,
  kinds: readonly KindSpec[],
): Record<string, KindVersionInfo> | undefined {
  const used = new Set<string>();
  const walk = (g: GraphRecord) => {
    for (const node of g.nodes) {
      if (node.type) used.add(node.type);
      if (node.type === 'cluster' && isGraphRecord(node.data?.graph)) {
        walk(node.data.graph);
      }
    }
  };
  walk(graph);
  for (const mod of Object.values(modules)) walk(mod);

  const out: Record<string, KindVersionInfo> = {};
  for (const type of used) {
    const spec = kindOf(kinds, type);
    if (!spec || (spec.version === undefined && spec.hash === undefined)) continue;
    out[type] = {
      ...(spec.version !== undefined ? { version: spec.version } : {}),
      ...(spec.hash !== undefined ? { hash: spec.hash } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
