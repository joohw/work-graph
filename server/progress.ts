import { RUN_STORE_FAILED, summaryOfRun, type RunManager, type RunSummary } from '../engine';
import { toRunResult } from './evaluate';

// What the canvas needs to follow a run: the results settled so far, the nodes executing now, and the reason there is no
// usable result when there is none. A node that failed is reported by its result, not as the run's error.
export interface RunProgressView {
  run: RunSummary;
  running: string[];
  busy: boolean;
  result: ReturnType<typeof toRunResult>;
  error?: string;
}

export async function runProgress(runs: RunManager, id: string): Promise<RunProgressView | undefined> {
  // Activity is read before the record: a run leaves the active set only after its final record is saved, so a run that
  // is no longer active has its final status on disk.
  const active = runs.isActive(id);
  const busy = runs.hasPass(id);
  const running = runs.running(id);
  const run = await runs.get(id);
  if (!run) return undefined;
  const result = toRunResult(run.report ?? { nodes: {}, ports: {} });
  const ended = run.status === 'succeeded' || run.status === 'failed' || run.status === 'stopped';
  const hasFailedNode = (result.failed?.length ?? 0) > 0;
  let error: string | undefined;
  if (!ended && !active) error = '运行已中断，服务端不再执行它';
  else if (run.status === 'stopped') error = run.error?.message ?? '运行已停止';
  else if (run.status === 'failed' && (!hasFailedNode || run.error?.code === RUN_STORE_FAILED)) {
    error = run.error?.message ?? '运行失败';
  }
  return { run: summaryOfRun(run), running, busy, result, ...(error ? { error } : {}) };
}
