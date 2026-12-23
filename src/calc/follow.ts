import { getRunResult, isRunEnded, type RunProgress } from './api';

export interface RunFollow {
  // Resolves with the final progress once the run has ended. Resolves with undefined when the follow is closed first.
  done: Promise<RunProgress | undefined>;
  close(): void;
}

// Follows a run through its SSE event stream. When `event: progress` is pushed directly by the server, progress
// updates require zero extra `GET /result` round-trips; `GET /result` is used only as a reconnect/legacy fallback.
export function followRun(
  id: string,
  onProgress: (progress: RunProgress) => void,
  projectId?: string | null,
): RunFollow {
  let resolveDone!: (progress: RunProgress | undefined) => void;
  let rejectDone!: (err: unknown) => void;
  const done = new Promise<RunProgress | undefined>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const base = projectId ? `/api/projects/${encodeURIComponent(projectId)}/runs` : '/api/runs';
  const source = new EventSource(`${base}/${encodeURIComponent(id)}/events?follow=1&progress=1`);
  let closed = false;
  let fetching = false;
  let again = false;

  const stop = () => {
    closed = true;
    source.close();
  };

  const applyProgress = (progress: RunProgress): boolean => {
    if (closed) return true;
    onProgress(progress);
    if (isRunEnded(progress.run.status) || progress.error) {
      stop();
      resolveDone(progress);
      return true;
    }
    return false;
  };

  const refresh = async (): Promise<void> => {
    if (closed) return;
    if (fetching) {
      again = true;
      return;
    }
    fetching = true;
    try {
      do {
        again = false;
        const progress = await getRunResult(id, projectId);
        if (applyProgress(progress)) return;
      } while (again);
    } catch (err) {
      if (!closed) {
        stop();
        rejectDone(err);
      }
    } finally {
      fetching = false;
    }
  };

  const supportsProgressPush = typeof source.addEventListener === 'function';
  if (supportsProgressPush) {
    source.addEventListener('progress', (ev) => {
      if (closed) return;
      try {
        const progress = JSON.parse((ev as MessageEvent).data) as RunProgress;
        applyProgress(progress);
      } catch {
        void refresh();
      }
    });
  }

  source.onmessage = () => void refresh();
  // The stream ends when the run ends, and a browser would reconnect to a finished run. Asking for the result first
  // settles the follow; the stream is only reopened while the run is still going.
  source.onerror = () => void refresh();
  if (!supportsProgressPush) void refresh();

  return {
    done,
    close: () => {
      if (closed) return;
      stop();
      resolveDone(undefined);
    },
  };
}
