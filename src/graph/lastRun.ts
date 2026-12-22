import type { RunResult } from '../calc/calc';

export type RunModeName = 'play' | 'test';

export interface StoredRun {
  signature: string;
  mode: RunModeName;
  at: number;
  result: RunResult;
}

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem'>;
type RemoveStorage = Pick<Storage, 'removeItem'>;

const PREFIX = 'work-graph:last-run:';

// One last-run snapshot per project graph (or one ad-hoc slot outside a project). The document signature guards
// against restoring a result for an edited graph.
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
  signature: string,
  storage: ReadStorage | null = typeof localStorage === 'undefined' ? null : localStorage,
): StoredRun | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRun>;
    if (parsed.signature !== signature || typeof parsed.result !== 'object' || parsed.result === null) return null;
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
