import fs from 'node:fs';
import path from 'node:path';
import type { Host } from '../engine';
import { kindsOf } from '../examples/kinds';
import { usecaseOf } from './examples';
import { ProjectKindRegistry, type ProjectKindsSnapshot } from './kinds';
import {
  listProjectJsonFiles,
  projectDir,
  projectKey,
  readGraph,
  resolveProjectFile,
  setKindsChangeHandler,
} from './project';

// Weights are JSON files in the project folder when one is open, else in weights/ next to the server
// (written by scripts/train_mnist.py). A 读取 node only ever reads .json files.
const WEIGHTS_DIR = path.resolve(process.cwd(), 'weights');
const WEIGHTS_NAME = /^[\w.-]+\.json$/;
const DATA_DIR = process.env.WORK_GRAPH_DATA_DIR
  ? path.resolve(process.env.WORK_GRAPH_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const KIND_CACHE_DIR = path.join(DATA_DIR, 'kind-cache');

const fallbackKinds = new ProjectKindRegistry(KIND_CACHE_DIR);
const registries = new Map<string, { registry: ProjectKindRegistry; usecase?: string | null }>();

export function projectKindsFor(
  dir?: string | null,
  cacheDir?: string,
  usecase?: string | null,
): ProjectKindRegistry {
  const target = dir === undefined ? projectDir() : projectDir(dir);
  if (!target) return fallbackKinds;
  const key = projectKey(target);
  let entry = registries.get(key);
  if (!entry) {
    entry = {
      registry: new ProjectKindRegistry(cacheDir ?? KIND_CACHE_DIR),
      ...(usecase !== undefined ? { usecase } : {}),
    };
    registries.set(key, entry);
  } else if (usecase !== undefined) {
    entry.usecase = usecase;
  }
  return entry.registry;
}

// Proxy forwarding to the currently active default project's registry (used by MCP and legacy callers).
export const projectKinds: ProjectKindRegistry = new Proxy(fallbackKinds, {
  get(_target, prop) {
    const active = projectKindsFor();
    const value = Reflect.get(active, prop, active);
    return typeof value === 'function' ? value.bind(active) : value;
  },
});

export async function reloadProjectKinds(
  dir?: string | null,
  options: { usecase?: string | null; cacheDir?: string } = {},
): Promise<ProjectKindsSnapshot> {
  const target = dir === undefined ? projectDir() : projectDir(dir);
  const registry = projectKindsFor(target, options.cacheDir, options.usecase);
  const storedUsecase = target ? registries.get(projectKey(target))?.usecase : undefined;
  const usecase = options.usecase !== undefined ? options.usecase : storedUsecase !== undefined ? storedUsecase : usecaseOf(target);
  const reserved = new Set(kindsOf(usecase).map((k) => k.type));
  return registry.reload(target, reserved);
}

export function clearProjectKinds(dir?: string | null): void {
  const target = dir === undefined ? projectDir() : projectDir(dir);
  if (!target) {
    fallbackKinds.clear();
    return;
  }
  const key = projectKey(target);
  registries.get(key)?.registry.clear();
  registries.delete(key);
}

setKindsChangeHandler(async (changedProject) => {
  await reloadProjectKinds(changedProject);
});

// Names a 读取 node can pick from: files in the project folder, or in weights/ without a project.
export function listWeightFiles(dir?: string | null): string[] {
  const target = dir === undefined ? projectDir() : projectDir(dir);
  if (target) return listProjectJsonFiles(target);
  try {
    return fs
      .readdirSync(WEIGHTS_DIR)
      .filter((name) => WEIGHTS_NAME.test(name))
      .sort();
  } catch {
    return [];
  }
}

// Parsed weight files, keyed by full path. A file is read again only when its modification time changes,
// so several 读取 nodes over the same file parse it once.
const weightsCache = new Map<string, { mtimeMs: number; data: Record<string, unknown> }>();

function weightsPath(file: string, dir?: string | null): string {
  const target = dir === undefined ? projectDir() : projectDir(dir);
  if (target) return resolveProjectFile(file, target);
  if (!WEIGHTS_NAME.test(file)) throw new Error('文件必须是 weights 文件夹里的 .json 文件名');
  return path.join(WEIGHTS_DIR, file);
}

function readWeights(file: string, dir?: string | null): Record<string, unknown> {
  const target = dir === undefined ? projectDir() : projectDir(dir);
  const full = weightsPath(file, target);
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(full).mtimeMs;
  } catch {
    throw new Error(
      target ? `读不到 ${file}，请确认文件在项目文件夹里` : `读不到 weights/${file}，请先运行 scripts/train_mnist.py`,
    );
  }
  const cached = weightsCache.get(full);
  if (cached && cached.mtimeMs === mtimeMs) return cached.data;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    throw new Error(`${file} 不是有效的 JSON`);
  }
  const data = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  weightsCache.set(full, { mtimeMs, data });
  return data;
}

// Returns a Host scoped to the given project directory (or the active default project when omitted).
export function hostFor(dir?: string | null, options: { usecase?: string | null; cacheDir?: string } = {}): Host {
  const target = dir === undefined ? undefined : projectDir(dir);
  return {
    get kinds() {
      const current = target === undefined ? projectDir() : target;
      const registry = projectKindsFor(current, options.cacheDir, options.usecase);
      const usecase = options.usecase !== undefined ? options.usecase : usecaseOf(current);
      return [...kindsOf(usecase), ...registry.specs()];
    },
    readModule: (file) => readGraph(file, target),
    readWeights: (file) => readWeights(file, target),
  };
}

// What the engine may read outside the graph: other graph files in the project, weight files, and dynamic project kinds.
export const host: Host = hostFor();
