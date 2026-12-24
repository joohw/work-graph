import { isGraphRecord } from '../../engine/blocks';
import { dirtyBetween, type DirtyPlan, type GraphTree } from '../../engine/dirty';
import { shapeOf } from '../../engine/ports';
import { kindOf, type KindSpec } from '../../engine/registry';
import { keyOf, type GraphRecord, type Host } from '../../engine/types';
import type { CalcValue, RunResult } from '../calc/calc';
import { serializeDocument, type GraphDocument } from './store';
import { translate } from '../i18n';

export type RunModeName = 'play' | 'test';

export interface StoredRun {
  runId?: string;
  mode: RunModeName;
  graph: GraphRecord;
  modules?: Record<string, GraphRecord>;
  at: number;
  result: RunResult;
}

export interface FilteredRunView {
  values: Record<string, CalcValue>;
  errors: Record<string, string>;
  failed: Set<string>;
  // Measured compute time of each node whose result is still valid after filtering.
  durations: Record<string, number>;
  // Full keys of nodes that still hold a valid settled result (for the green `.ran` border).
  settled: Set<string>;
  dirty: DirtyPlan;
}

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem'>;
type RemoveStorage = Pick<Storage, 'removeItem'>;

const PREFIX = 'work-graph:last-run:';

// Converts an editor document into a serializable GraphRecord stripped of layout and view-only fields.
export function toGraphRecord(doc: GraphDocument): GraphRecord {
  const clean = serializeDocument(doc);
  return { nodes: clean.nodes, edges: clean.edges };
}

// One last-run snapshot per project graph (or one ad-hoc slot outside a project).
export function lastRunKey(projectPath: string | null, activeGraph: string | null): string {
  return `${PREFIX}${projectPath && activeGraph ? `${projectPath}::${activeGraph}` : 'ad-hoc'}`;
}

export function saveLastRun(
  key: string,
  stored: StoredRun,
  storage: WriteStorage | null = typeof localStorage === 'undefined' ? null : localStorage,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(stored));
  } catch {
    // Storage can be unavailable or full; the run result still lives in React state/backend history.
  }
}

export function loadLastRun(
  key: string,
  storage: ReadStorage | null = typeof localStorage === 'undefined' ? null : localStorage,
): StoredRun | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRun>;
    if (parsed.mode !== 'play' && parsed.mode !== 'test') return null;
    if (!isGraphRecord(parsed.graph)) return null;
    if (typeof parsed.result !== 'object' || parsed.result === null) return null;
    return parsed as StoredRun;
  } catch {
    return null;
  }
}

export function clearLastRun(
  key: string,
  storage: RemoveStorage | null = typeof localStorage === 'undefined' ? null : localStorage,
): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

function treeHost(modules: Readonly<Record<string, GraphRecord>>, kinds: readonly KindSpec[]): Host {
  return {
    kinds,
    readModule: (path: string) => {
      if (Object.hasOwn(modules, path)) return modules[path];
      throw new Error(translate('error.missingSubgraph', { path }));
    },
    readWeights: () => ({}),
  };
}

// Collects every executable node key and output port key present in `tree` under `mode`.
export function executableKeysOf(
  tree: GraphTree,
  kinds: readonly KindSpec[],
  mode: RunModeName,
): { nodes: Set<string>; ports: Set<string> } {
  const host = treeHost(tree.modules ?? {}, kinds);
  const nodes = new Set<string>();
  const ports = new Set<string>();

  const walk = (graph: GraphRecord, path: readonly string[], moduleStack: readonly string[]) => {
    for (const node of graph.nodes) {
      const kind = kindOf(kinds, node.type);
      if (kind?.role === 'testInput' && (mode !== 'test' || path.length > 0)) continue;
      const full = keyOf(path, node.id);
      nodes.add(full);
      const shape = shapeOf(node, host, moduleStack);
      for (const port of shape.ports.outputs) ports.add(`${full}:${port.key}`);
      if (kind?.role === 'block' && shape.block && !shape.fault) {
        const nextStack = shape.block.modulePath ? [...moduleStack, shape.block.modulePath] : moduleStack;
        walk(shape.block.graph, [...path, node.id], nextStack);
      }
    }
  };

  walk(tree.graph, [], []);
  return { nodes, ports };
}

// Masks out results of any node or port dirtied between `base` and `current`, while preserving clean upstream and
// sibling results. Because `base` itself is kept intact, undoing an edit immediately restores the masked values.
export function filterDirtyResult(
  base: StoredRun,
  current: GraphTree,
  kinds: readonly KindSpec[],
  forceDirtyIds?: ReadonlySet<string>,
): FilteredRunView {
  const dirty = dirtyBetween(
    { graph: base.graph, modules: base.modules },
    current,
    kinds,
    base.mode,
    forceDirtyIds,
  );
  const existing = executableKeysOf(current, kinds, base.mode);

  const values: Record<string, CalcValue> = {};
  for (const [key, val] of Object.entries(base.result.values ?? {})) {
    if (key.includes(':')) {
      if (existing.ports.has(key) && !dirty.ports.has(key)) values[key] = val;
    } else if (existing.nodes.has(key) && !dirty.nodes.has(key)) {
      values[key] = val;
    }
  }

  const errors: Record<string, string> = {};
  for (const [key, msg] of Object.entries(base.result.errors ?? {})) {
    if (existing.nodes.has(key) && !dirty.nodes.has(key)) errors[key] = msg;
  }

  const failed = new Set<string>();
  for (const key of base.result.failed ?? []) {
    if (existing.nodes.has(key) && !dirty.nodes.has(key)) failed.add(key);
  }

  const durations: Record<string, number> = {};
  for (const [key, ms] of Object.entries(base.result.durations ?? {})) {
    if (existing.nodes.has(key) && !dirty.nodes.has(key)) durations[key] = ms;
  }

  const settled = new Set<string>();
  for (const key of Object.keys(values)) {
    const nodeKey = key.split(':')[0];
    if (existing.nodes.has(nodeKey) && !dirty.nodes.has(nodeKey) && !failed.has(nodeKey)) {
      settled.add(nodeKey);
    }
  }

  return { values, errors, failed, durations, settled, dirty };
}

// True when `base` already covers every executable node in `current` with zero dirty, failed or unsettled nodes.
export function allNodesSettled(base: StoredRun, current: GraphTree, kinds: readonly KindSpec[]): boolean {
  const dirty = dirtyBetween({ graph: base.graph, modules: base.modules }, current, kinds, base.mode);
  if (dirty.nodes.size > 0 || dirty.ports.size > 0) return false;
  if ((base.result.failed?.length ?? 0) > 0 || Object.keys(base.result.errors ?? {}).length > 0) return false;
  const existing = executableKeysOf(current, kinds, base.mode);
  if (existing.nodes.size === 0) return false;
  const timing = base.result.timing ?? {};
  for (const key of existing.nodes) {
    if (!Object.hasOwn(timing, key)) return false;
  }
  return true;
}
