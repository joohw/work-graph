import { createHash, randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  Fault,
  RunManager,
  summaryOfRun,
  type ExecutionIsolation,
  type GraphRecord,
  type Host,
  type RunRecord,
  type RunSummary,
} from '../engine';
import { isUsecase } from '../examples/kinds';
import { ProcessConnectorRuntime } from './connector';
import { examplePath, usecaseOf } from './examples';
import { clearProjectKinds, hostFor, projectKindsFor, reloadProjectKinds } from './host';
import type { ProjectKindsSnapshot } from './kinds';
import { ProjectLeaseManager } from './lease';
import { closeProject, projectKey, readGraph } from './project';
import { FileRunStore } from './runStore';
import { LayeredSecretReader, SecretStore, type SecretReader } from './secretStore';
import { FileStateStore } from './stateStore';
import { graphOfBody } from './httpUtils';
import { TimerScheduler, type ProjectMode } from './triggers';

const PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const MAX_RECENT_PROJECTS = 6;
const DEFAULT_EMPTY_GRAPH = {
  format: 'work-graph',
  version: 1,
  nodes: [],
  edges: [],
};

export interface ProjectMeta {
  id: string;
  name: string;
  template?: string;
  createdAt: number;
  updatedAt: number;
}

interface ProjectsRegistryFile {
  version: 1;
  projects: ProjectMeta[];
  recentIds?: string[];
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

function adHocIdOf(dir: string): string {
  const hash = createHash('sha256').update(projectKey(dir)).digest('hex').slice(0, 12);
  return `adhoc-${hash}`;
}

function sanitizeProjectId(raw: string): string {
  const id = raw.trim();
  if (!PROJECT_ID_RE.test(id)) {
    throw new Fault('project.invalid_id', '项目 ID 必须以字母或数字开头，仅含字母、数字、- 和 _（最多 64 字符）');
  }
  return id;
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

async function copyExampleTemplate(sourceDir: string, targetRepoDir: string): Promise<void> {
  await fs.mkdir(targetRepoDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    // Skip repo-level use-case adapter source files and VCS/dependency directories.
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'kinds.ts' || entry.name === 'nodes.tsx') {
      continue;
    }
    const src = path.join(sourceDir, entry.name);
    const dst = path.join(targetRepoDir, entry.name);
    await fs.cp(src, dst, { recursive: true });
  }
}

export type ProjectRunEvent =
  | { type: 'run.started'; run: RunSummary }
  | { type: 'run.finished'; run: RunSummary }
  | { type: 'runs.cleared'; graphPath: string; clearedAt: number }
  | { type: 'project.mode'; mode: ProjectMode };

// Isolated runtime container for one project (or the standalone default runtime when no project is selected).
// Each instance owns separate runs, state, secrets, compiled kind cache, and subprocess working directory.
export class ProjectRuntime {
  readonly workDir: string;
  readonly kindCacheDir: string;
  readonly runsDir: string;
  readonly stateFile: string;
  readonly secretsFile: string;
  readonly clearedFile: string;
  readonly runStore: FileRunStore;
  readonly secrets: SecretStore;
  readonly effectiveSecrets: SecretReader;
  readonly connector: ProcessConnectorRuntime;
  readonly runManager: RunManager;
  readonly leases = new ProjectLeaseManager();
  readonly triggers: TimerScheduler;

  private projectMode: ProjectMode = 'edit';
  private activeSessionId: string | null = null;
  private sessionPromise: Promise<RunRecord> | null = null;
  private readonly cleared = new Map<string, number>();
  private readonly runListeners = new Set<(event: ProjectRunEvent) => void>();
  private clearedWriteChain: Promise<void> = Promise.resolve();
  private statePromise: Promise<FileStateStore> | null = null;
  private disposed = false;

  constructor(
    readonly id: string,
    readonly repoDir: string | null,
    readonly runtimeDir: string,
    private readonly explicitUsecase?: string | null,
    private readonly globalSecrets?: SecretStore,
  ) {
    this.workDir = path.join(runtimeDir, 'work');
    this.kindCacheDir = path.join(runtimeDir, 'kind-cache');
    this.runsDir = path.join(runtimeDir, 'runs');
    this.stateFile = path.join(runtimeDir, 'state.json');
    this.secretsFile = path.join(runtimeDir, 'secrets.json');
    this.clearedFile = path.join(runtimeDir, 'cleared.json');

    fsSync.mkdirSync(this.workDir, { recursive: true });
    this.loadClearedSync();

    this.runStore = new FileRunStore(this.runsDir);
    this.secrets = SecretStore.openSync(this.secretsFile);
    this.effectiveSecrets = this.globalSecrets ? new LayeredSecretReader(this.secrets, this.globalSecrets) : this.secrets;
    this.connector = new ProcessConnectorRuntime({
      secrets: this.effectiveSecrets,
      isolation: () => this.isolation(),
    });
    this.runManager = new RunManager({
      store: this.runStore,
      host: this.host(),
      connector: this.connector,
      isolation: () => this.isolation(),
    });
    this.triggers = new TimerScheduler(this);
  }

  get mode(): ProjectMode {
    return this.projectMode;
  }

  get sessionRunId(): string | null {
    return this.activeSessionId && this.runManager.isActive(this.activeSessionId) ? this.activeSessionId : null;
  }

  setMode(mode: ProjectMode): ProjectMode {
    this.projectMode = mode;
    this.triggers.sync(mode);
    if (mode === 'edit' && this.activeSessionId) {
      const closingId = this.activeSessionId;
      this.activeSessionId = null;
      void this.runManager.finishSession(closingId).catch(() => {});
    }
    for (const listener of this.runListeners) {
      listener({ type: 'project.mode', mode });
    }
    return this.projectMode;
  }

  async ensureSessionRun(graphOverride?: GraphRecord, graphPath = 'main.wg.json'): Promise<RunRecord> {
    const existingId = this.sessionRunId;
    if (existingId) {
      const current = await this.runManager.get(existingId);
      if (current) return current;
    }
    if (this.sessionPromise) return this.sessionPromise;
    const op = (async () => {
      let graph = graphOverride;
      if (!graph && this.repoDir) {
        try {
          graph = graphOfBody(readGraph(graphPath, this.repoDir));
        } catch {
          graph = undefined;
        }
      }
      await this.reloadKinds();
      const session = await this.runManager.startSession('play', graph ?? { nodes: [], edges: [] }, {
        host: this.host(),
        graphPath,
      });
      this.activeSessionId = session.id;
      this.notifyRunStarted(session);
      return session;
    })();
    this.sessionPromise = op;
    try {
      return await op;
    } finally {
      if (this.sessionPromise === op) this.sessionPromise = null;
    }
  }

  async enterRunMode(graphOverride?: GraphRecord): Promise<{ mode: ProjectMode; run: RunRecord }> {
    this.setMode('run');
    const run = await this.ensureSessionRun(graphOverride, 'main.wg.json');
    return { mode: 'run', run };
  }

  async enterEditMode(): Promise<{ mode: ProjectMode; run?: RunRecord }> {
    const closingId = this.sessionRunId;
    this.activeSessionId = null;
    this.setMode('edit');
    if (!closingId) return { mode: 'edit' };
    const run = await this.runManager.finishSession(closingId);
    return { mode: 'edit', run };
  }

  syncTriggers(): void {
    this.triggers.sync(this.projectMode);
  }

  get usecase(): string | null {
    if (this.explicitUsecase !== undefined) return this.explicitUsecase;
    return this.repoDir ? usecaseOf(this.repoDir) : null;
  }

  isolation(): ExecutionIsolation {
    fsSync.mkdirSync(this.workDir, { recursive: true });
    return {
      cwd: this.workDir,
      env: {
        ...this.effectiveSecrets.env(),
        WORK_GRAPH_PROJECT_ID: this.id,
      },
      isolateEnv: true,
      redact: this.effectiveSecrets.values(),
    };
  }

  host(): Host {
    return hostFor(this.repoDir, {
      usecase: this.usecase,
      cacheDir: this.kindCacheDir,
    });
  }

  async reloadKinds(): Promise<ProjectKindsSnapshot> {
    if (!this.repoDir) return { projectPath: null, entries: [], errors: [] };
    return reloadProjectKinds(this.repoDir, {
      usecase: this.usecase,
      cacheDir: this.kindCacheDir,
    });
  }

  kindsRegistry() {
    return projectKindsFor(this.repoDir, this.kindCacheDir);
  }

  stateStore(): Promise<FileStateStore> {
    if (!this.statePromise) {
      this.statePromise = FileStateStore.open(this.stateFile);
    }
    return this.statePromise;
  }

  private loadClearedSync(): void {
    try {
      const parsed = JSON.parse(fsSync.readFileSync(this.clearedFile, 'utf8')) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'number' && Number.isFinite(v)) this.cleared.set(k, v);
      }
    } catch {
      // Missing or invalid cleared state defaults to empty.
    }
  }

  private persistCleared(): Promise<void> {
    const data = Object.fromEntries(this.cleared);
    const op = this.clearedWriteChain.then(() => writeJsonAtomic(this.clearedFile, data));
    this.clearedWriteChain = op.catch(() => {});
    return op;
  }

  clearedGraphs(): Record<string, number> {
    return Object.fromEntries(this.cleared);
  }

  async markCleared(graphPath = 'main.wg.json'): Promise<number> {
    const clean = graphPath.trim() || 'main.wg.json';
    const ts = Date.now();
    this.cleared.set(clean, ts);
    await this.persistCleared();
    for (const listener of this.runListeners) {
      listener({ type: 'runs.cleared', graphPath: clean, clearedAt: ts });
    }
    return ts;
  }

  subscribeRuns(listener: (event: ProjectRunEvent) => void): () => void {
    this.runListeners.add(listener);
    return () => {
      this.runListeners.delete(listener);
    };
  }

  notifyRunStarted(run: RunRecord): void {
    const graphKey = run.graphPath || 'main.wg.json';
    if (this.cleared.delete(graphKey)) {
      void this.persistCleared().catch(() => {});
    }
    const summary: RunSummary = {
      id: run.id,
      mode: run.mode,
      status: run.status,
      ...(run.graphPath !== undefined ? { graphPath: run.graphPath } : {}),
      createdAt: run.createdAt,
      ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
      ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
      seq: run.seq,
      ...(run.error !== undefined ? { error: run.error } : {}),
      ...(run.retryOf !== undefined ? { retryOf: run.retryOf } : {}),
      ...(run.baseRunId !== undefined ? { baseRunId: run.baseRunId } : {}),
    };
    for (const listener of this.runListeners) {
      listener({ type: 'run.started', run: summary });
    }
    const off = this.runManager.subscribe(run.id, (event) => {
      if (event.type !== 'run.finished') return;
      off();
      void this.runManager
        .get(run.id)
        .then((finished) => {
          if (!finished || this.disposed) return;
          const doneSummary = summaryOfRun(finished);
          for (const listener of this.runListeners) {
            listener({ type: 'run.finished', run: doneSummary });
          }
        })
        .catch(() => {});
      if (!this.disposed && event.data.exitRequested === true && this.projectMode === 'run') {
        if (this.activeSessionId === run.id) this.activeSessionId = null;
        this.setMode('edit');
      }
    });
  }

  async recover(): Promise<void> {
    await this.runManager.recover();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.activeSessionId = null;
    this.triggers.dispose();
    this.leases.dispose();
    this.runListeners.clear();
    const summaries = await this.runManager.list();
    for (const run of summaries) {
      if (this.runManager.isActive(run.id)) {
        await this.runManager.stop(run.id).catch(() => undefined);
      }
    }
    if (this.repoDir) {
      closeProject(this.repoDir);
      clearProjectKinds(this.repoDir);
    }
  }
}

// Manages backend-owned projects (`DATA_DIR/projects/<id>/{repo,runtime}`) as well as isolated runtimes for
// ad-hoc local folders and standalone runs.
export class ProjectRuntimeManager {
  private readonly registryFile: string;
  private readonly projectsRoot: string;
  private readonly adHocRoot: string;
  readonly globalSecretsFile: string;
  readonly globalSecrets: SecretStore;
  private readonly metas = new Map<string, ProjectMeta>();
  private recentIds: string[] = [];
  private readonly runtimes = new Map<string, ProjectRuntime>();
  private readonly adHocRuntimes = new Map<string, ProjectRuntime>();
  private readonly fallbackRuntime: ProjectRuntime;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(readonly dataDir: string) {
    this.registryFile = path.join(dataDir, 'projects.json');
    this.projectsRoot = path.join(dataDir, 'projects');
    this.adHocRoot = path.join(dataDir, 'ad-hoc');
    this.globalSecretsFile = path.join(dataDir, 'secrets.json');
    this.globalSecrets = SecretStore.openSync(this.globalSecretsFile);
    this.fallbackRuntime = new ProjectRuntime('default', null, path.join(dataDir, 'default'), null, this.globalSecrets);
  }

  async init(): Promise<void> {
    await this.loadRegistry();
    await this.fallbackRuntime.recover();
    for (const meta of this.metas.values()) {
      const rt = this.ensureManagedRuntime(meta);
      await rt.recover();
    }
  }

  private async loadRegistry(): Promise<void> {
    let text: string;
    try {
      text = await fs.readFile(this.registryFile, 'utf8');
    } catch (err) {
      if (isNotFound(err)) return;
      throw err;
    }
    const parsed = JSON.parse(text) as Partial<ProjectsRegistryFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.projects)) {
      throw new Error('projects.json 格式无效');
    }
    this.metas.clear();
    for (const item of parsed.projects) {
      if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
      this.metas.set(item.id, item);
    }
    this.recentIds = [];
    if (Array.isArray(parsed.recentIds)) {
      const seen = new Set<string>();
      for (const rawId of parsed.recentIds) {
        if (typeof rawId !== 'string' || seen.has(rawId) || !this.metas.has(rawId)) continue;
        seen.add(rawId);
        this.recentIds.push(rawId);
        if (this.recentIds.length >= MAX_RECENT_PROJECTS) break;
      }
    }
  }

  private persistRegistry(): Promise<void> {
    this.writeChain = this.writeChain.then(async () => {
      const payload: ProjectsRegistryFile = {
        version: 1,
        projects: this.listProjects(),
        recentIds: [...this.recentIds],
      };
      await writeJsonAtomic(this.registryFile, payload);
    });
    return this.writeChain;
  }

  private recordRecent(id: string): void {
    this.recentIds = [id, ...this.recentIds.filter((item) => item !== id)].slice(0, MAX_RECENT_PROJECTS);
  }

  listProjects(): ProjectMeta[] {
    return [...this.metas.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  listRecentProjects(): ProjectMeta[] {
    const out: ProjectMeta[] = [];
    for (const id of this.recentIds) {
      const meta = this.metas.get(id);
      if (meta) out.push(meta);
    }
    return out;
  }

  async touchRecent(id: string): Promise<void> {
    if (!this.metas.has(id)) return;
    if (this.recentIds[0] === id) return;
    this.recordRecent(id);
    await this.persistRegistry();
  }

  getProject(id: string): ProjectMeta | undefined {
    return this.metas.get(id);
  }

  projectRepoDir(id: string): string {
    return path.join(this.projectsRoot, sanitizeProjectId(id), 'repo');
  }

  projectRuntimeDir(id: string): string {
    return path.join(this.projectsRoot, sanitizeProjectId(id), 'runtime');
  }

  private ensureManagedRuntime(meta: ProjectMeta): ProjectRuntime {
    const existing = this.runtimes.get(meta.id);
    if (existing) return existing;
    const repoDir = this.projectRepoDir(meta.id);
    const runtimeDir = this.projectRuntimeDir(meta.id);
    const usecase = meta.template && isUsecase(meta.template) ? meta.template : null;
    const runtime = new ProjectRuntime(meta.id, repoDir, runtimeDir, usecase, this.globalSecrets);
    this.runtimes.set(meta.id, runtime);
    return runtime;
  }

  async createProject(input: { id?: string; name: string; template?: string }): Promise<ProjectMeta> {
    const name = input.name.trim();
    if (!name) throw new Fault('project.invalid', '项目名称不能为空');
    const id = input.id ? sanitizeProjectId(input.id) : `proj-${randomUUID().slice(0, 8)}`;
    if (this.metas.has(id)) {
      throw new Fault('project.exists', `项目已存在：${id}`);
    }

    const template = input.template?.trim() || undefined;
    const repoDir = this.projectRepoDir(id);
    const runtimeDir = this.projectRuntimeDir(id);

    try {
      if (template) {
        const sourceDir = examplePath(template);
        await copyExampleTemplate(sourceDir, repoDir);
      } else {
        await fs.mkdir(repoDir, { recursive: true });
        await writeJsonAtomic(path.join(repoDir, 'main.wg.json'), DEFAULT_EMPTY_GRAPH);
      }
      await fs.mkdir(path.join(runtimeDir, 'work'), { recursive: true });
    } catch (err) {
      await fs.rm(path.join(this.projectsRoot, id), { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }

    const now = Date.now();
    const meta: ProjectMeta = {
      id,
      name,
      ...(template ? { template } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.metas.set(id, meta);
    this.recordRecent(id);
    await this.persistRegistry();

    const runtime = this.ensureManagedRuntime(meta);
    await runtime.reloadKinds().catch(() => undefined);
    return meta;
  }

  async updateProject(id: string, patch: { name?: string }): Promise<ProjectMeta> {
    const meta = this.metas.get(id);
    if (!meta) throw new Fault('project.not_found', `不存在项目：${id}`);
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new Fault('project.invalid', '项目名称不能为空');
      meta.name = name;
    }
    meta.updatedAt = Date.now();
    await this.persistRegistry();
    return { ...meta };
  }

  async deleteProject(id: string): Promise<void> {
    const meta = this.metas.get(id);
    if (!meta) throw new Fault('project.not_found', `不存在项目：${id}`);
    const runtime = this.runtimes.get(id);
    if (runtime) {
      await runtime.dispose();
      this.runtimes.delete(id);
    }
    this.metas.delete(id);
    this.recentIds = this.recentIds.filter((item) => item !== id);
    await this.persistRegistry();
    await fs.rm(path.join(this.projectsRoot, sanitizeProjectId(id)), { recursive: true, force: true });
  }

  forProject(id: string): ProjectRuntime {
    const meta = this.metas.get(id);
    if (!meta) throw new Fault('project.not_found', `不存在项目：${id}`);
    return this.ensureManagedRuntime(meta);
  }

  forPath(dir?: string | null): ProjectRuntime {
    if (!dir || !dir.trim()) return this.fallbackRuntime;
    const resolved = path.resolve(dir);
    const key = projectKey(resolved);

    // If this path belongs to a managed project's repo directory, return its managed runtime.
    for (const meta of this.metas.values()) {
      if (projectKey(this.projectRepoDir(meta.id)) === key) {
        return this.ensureManagedRuntime(meta);
      }
    }

    const existing = this.adHocRuntimes.get(key);
    if (existing) return existing;
    const id = adHocIdOf(resolved);
    const runtime = new ProjectRuntime(id, resolved, path.join(this.adHocRoot, id), undefined, this.globalSecrets);
    this.adHocRuntimes.set(key, runtime);
    return runtime;
  }

  defaultRuntime(): ProjectRuntime {
    return this.fallbackRuntime;
  }

  allRuntimes(): ProjectRuntime[] {
    return [this.fallbackRuntime, ...this.runtimes.values(), ...this.adHocRuntimes.values()];
  }

  async resolveRun(
    runId: string,
    hint: { projectId?: string; project?: string } = {},
  ): Promise<{ runtime: ProjectRuntime; run: RunRecord } | undefined> {
    if (hint.projectId) {
      const runtime = this.forProject(hint.projectId);
      const run = await runtime.runManager.get(runId);
      return run ? { runtime, run } : undefined;
    }
    if (hint.project) {
      const runtime = this.forPath(hint.project);
      const run = await runtime.runManager.get(runId);
      return run ? { runtime, run } : undefined;
    }
    for (const runtime of this.allRuntimes()) {
      const run = await runtime.runManager.get(runId);
      if (run) return { runtime, run };
    }
    return undefined;
  }
}
