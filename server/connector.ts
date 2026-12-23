import {
  Fault,
  newId,
  runWorkerTask,
  type ConnectorRequest,
  type ConnectorRuntime,
  type ExecutionIsolation,
  type Value,
  type WorkerTask,
} from '../engine';
import { findSecretPlaceholders, type SecretReader } from './secretStore';

export interface ProcessConnectorRuntimeOptions {
  secrets?: SecretReader;
  isolation?: ExecutionIsolation | (() => ExecutionIsolation | undefined);
}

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

function declaredRefsOf(request: ConnectorRequest): string[] {
  const refs = new Set<string>();
  if (Array.isArray(request.secretRefs)) {
    for (const ref of request.secretRefs) {
      if (typeof ref === 'string' && ref.trim()) refs.add(ref.trim());
    }
  }
  const dataRefs = request.data.secretRefs;
  if (Array.isArray(dataRefs)) {
    for (const ref of dataRefs) {
      if (typeof ref === 'string' && ref.trim()) refs.add(ref.trim());
    }
  }
  return [...refs];
}

// Executes connector nodes through local process workers (`wg-worker/0`). The first runtime supports the http driver
// (`httpRequest` kind); the same adapter can dispatch future drivers by task.runtime.kind.
//
// Retries follow ConnectorRequest.retry: only worker errors explicitly marked retryable are retried, with exponential
// backoff (backoffMs * 2^(attempt-1), capped at 30s). Effectful requests get one generated idempotency key reused by
// every attempt and sent to the HTTP worker as the Idempotency-Key header when absent.
export class ProcessConnectorRuntime implements ConnectorRuntime {
  constructor(private readonly options: ProcessConnectorRuntimeOptions = {}) {}

  private resolveIsolation(): ExecutionIsolation | undefined {
    const raw = this.options.isolation;
    return typeof raw === 'function' ? raw() : raw;
  }

  private resolveConfig(request: ConnectorRequest): { config: Record<string, unknown>; redact: string[] } {
    const secrets = this.options.secrets;
    const refs = declaredRefsOf(request);
    const placeholders = findSecretPlaceholders(request.data);

    if (!secrets) {
      if (refs.length > 0) throw new Fault('secret.missing', `缺少项目密钥：${refs[0]}`);
      if (placeholders.length > 0) throw new Fault('secret.missing', `缺少项目密钥：${placeholders[0]}`);
      return { config: request.data, redact: [] };
    }

    for (const ref of refs) secrets.resolveRef(ref);
    const config = placeholders.length > 0 ? secrets.resolveConfig(request.data) : request.data;
    return { config, redact: secrets.values() };
  }

  async run(request: ConnectorRequest): Promise<Value> {
    const attempts = Math.max(1, Math.floor(Number.isFinite(request.retry?.maxAttempts) ? (request.retry?.maxAttempts as number) : 1));
    const baseBackoff = Math.max(
      0,
      Number.isFinite(request.retry?.backoffMs) ? (request.retry?.backoffMs as number) : 0,
    );
    const idempotencyKey = request.idempotency === 'none' ? undefined : newId('idem');
    const taskId = newId('task');
    const isolation = this.resolveIsolation();
    const { config, redact: secretRedact } = this.resolveConfig(request);
    const redact = [...(isolation?.redact ?? []), ...secretRedact];

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (request.signal?.aborted) throw new Fault('run.cancelled', '运行已停止');
      const task: WorkerTask = {
        taskId,
        attempt,
        runtime: { kind: request.driver },
        config,
        inputs: request.inputs,
        timeoutMs: request.timeoutMs,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      };
      const result = await runWorkerTask(task, {
        timeoutMs: request.timeoutMs,
        ...(request.signal ? { signal: request.signal } : {}),
        ...(isolation?.cwd ? { cwd: isolation.cwd } : {}),
        ...(isolation?.env ? { env: isolation.env } : {}),
        ...(isolation?.isolateEnv ? { isolateEnv: isolation.isolateEnv } : {}),
        ...(redact.length > 0 ? { redact } : {}),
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
      const hinted =
        typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0
          ? Math.min(30_000, error.retryAfterMs + 300)
          : 0;
      await wait(Math.max(backoff, hinted), request.signal);
    }
    throw new Fault('connector.failed', '连接器执行失败');
  }
}
