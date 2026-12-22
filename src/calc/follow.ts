import { getRunResult, isRunEnded, type RunProgress } from './api';

export interface RunFollow {
  // Resolves with the final progress once the run has ended. Resolves with undefined when the follow is closed first.
  done: Promise<RunProgress | undefined>;
  close(): void;
}

// Follows a run through its event stream. Each event asks for the current result; nothing is asked on a timer. While a
// request is in flight, later events wait for it and then ask once more, so the last state is never skipped.
export function followRun(id: string, onProgress: (progress: RunProgress) => void): RunFollow {
  let resolveDone!: (progress: RunProgress | undefined) => void;
  let rejectDone!: (err: unknown) => void;
  const done = new Promise<RunProgress | undefined>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const source = new EventSource(`/api/runs/${encodeURIComponent(id)}/events?follow=1`);
  let closed = false;
  let fetching = false;
  let again = false;

  const stop = () => {
    closed = true;
    source.close();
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
        const progress = await getRunResult(id);
        if (closed) return;
        onProgress(progress);
        if (isRunEnded(progress.run.status) || progress.error) {
          stop();
          resolveDone(progress);
          return;
        }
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

  source.onmessage = () => void refresh();
  // The stream ends when the run ends, and a browser would reconnect to a finished run. Asking for the result first
  // settles the follow; the stream is only reopened while the run is still going.
  source.onerror = () => void refresh();
  void refresh();

  return {
    done,
    close: () => {
      if (closed) return;
      stop();
      resolveDone(undefined);
    },
  };
}
