import {
  Fault,
  newId,
  runWorkerTask,
  type ConnectorRequest,
  type ConnectorRuntime,
  type Value,
  type WorkerTask,
} from '../engine';

function isMatrix(value: unknown): value is number[][] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    Array.isArray(value[0]) &&
    value.every(
      (row) =>
        Array.isArray(row) &&
        row.length === value[0].length &&
        row.every((x) => typeof x === 'number' && Number.isFinite(x)),
    )
  );
}

function asValue(output: unknown): Value {
  if (typeof output === 'string') return output;
  if (typeof output === 'number' && Number.isFinite(output)) return output;
  if (isMatrix(output)) return output;
  throw new Fault('connector.bad_output', '连接器输出必须是数字、文字或矩阵');
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Fault('run.cancelled', '运行已停止'));
      return;
    }
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Fault('run.cancelled', '运行已停止'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Executes connector nodes through local process workers (`wg-worker/0`). The first runtime supports the http driver
// (`httpRequest` kind); the same adapter can dispatch future drivers by task.runtime.kind.
//
// Retries follow ConnectorRequest.retry: only worker errors explicitly marked retryable are retried, with exponential
// backoff (backoffMs * 2^(attempt-1), capped at 30s). Effectful requests get one generated idempotency key reused by
// every attempt and sent to the HTTP worker as the Idempotency-Key header when absent.
export class ProcessConnectorRuntime implements ConnectorRuntime {
  async run(request: ConnectorRequest): Promise<Value> {
    const attempts = Math.max(1, Math.floor(Number.isFinite(request.retry?.maxAttempts) ? (request.retry?.maxAttempts as number) : 1));
    const baseBackoff = Math.max(
      0,
      Number.isFinite(request.retry?.backoffMs) ? (request.retry?.backoffMs as number) : 0,
    );
    const idempotencyKey = request.idempotency === 'none' ? undefined : newId('idem');
    const taskId = newId('task');

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (request.signal?.aborted) throw new Fault('run.cancelled', '运行已停止');
      const task: WorkerTask = {
        taskId,
        attempt,
        runtime: { kind: request.driver },
        config: request.data,
        inputs: request.inputs,
        timeoutMs: request.timeoutMs,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      };
      const result = await runWorkerTask(task, {
        timeoutMs: request.timeoutMs,
        ...(request.signal ? { signal: request.signal } : {}),
      });
      if (result.status === 'cancelled') {
        throw new Fault('run.cancelled', result.error?.message ?? '运行已停止');
      }
      if (result.status === 'succeeded') return asValue(result.outputs?.out);

      const error = result.error ?? { code: 'connector.failed', message: '连接器执行失败', retryable: false };
      const retryable = error.retryable === true;
      if (!retryable || attempt >= attempts) {
        throw new Fault(error.code || 'connector.failed', error.message || '连接器执行失败');
      }
      const backoff = Math.min(30_000, baseBackoff * 2 ** (attempt - 1));
      await wait(backoff, request.signal);
    }
    throw new Fault('connector.failed', '连接器执行失败');
  }
}
