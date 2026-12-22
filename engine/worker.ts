import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newId } from './document';
import type { FlowMode } from './flow';
import { Fault, messageOf } from './types';

const HOST = fileURLToPath(new URL('./worker-host.mjs', import.meta.url));
export const WORKER_PROTOCOL = 'wg-worker/0';

export type WorkerRuntimeKind = 'http' | 'node' | 'cli' | 'python' | 'container' | 'function' | string;

export interface WorkerRuntimeSpec {
  kind: WorkerRuntimeKind;
  requires?: string[];
}

export interface WorkerTask {
  taskId: string;
  runId?: string;
  nodeId?: string;
  path?: string[];
  attempt?: number;
  mode?: FlowMode;
  runtime: WorkerRuntimeSpec;
  config: Record<string, unknown>;
  inputs: unknown[];
  timeoutMs?: number;
  idempotencyKey?: string;
}

export interface WorkerErrorInfo {
  code: string;
  message: string;
  retryable?: boolean;
  line?: number;
}

export interface WorkerLogEntry {
  level?: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  fields?: Record<string, unknown>;
}

export interface WorkerEnvelope<T = unknown> {
  protocol: typeof WORKER_PROTOCOL;
  type: string;
  id: string;
  taskId: string;
  seq?: number;
  payload: T;
}

export interface WorkerRunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onEvent?: (event: WorkerEnvelope) => void;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface WorkerResult {
  taskId: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  outputs?: Record<string, unknown>;
  metrics?: Record<string, number>;
  error?: WorkerErrorInfo;
  logs: WorkerLogEntry[];
}

function asErrorInfo(raw: unknown, fallbackCode: string, fallbackMessage: string): WorkerErrorInfo {
  if (typeof raw !== 'object' || raw === null) return { code: fallbackCode, message: fallbackMessage, retryable: false };
  const value = raw as Record<string, unknown>;
  return {
    code: typeof value.code === 'string' && value.code ? value.code : fallbackCode,
    message: typeof value.message === 'string' && value.message ? value.message : fallbackMessage,
    ...(typeof value.retryable === 'boolean' ? { retryable: value.retryable } : {}),
    ...(typeof value.line === 'number' && Number.isFinite(value.line) ? { line: value.line } : {}),
  };
}

function asMetrics(raw: unknown): Record<string, number> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// Spawns one local process worker for a task and speaks `wg-worker/0` JSON Lines over stdio. The worker process is
// killed when the task settles, fails, times out, or the caller aborts. This is the first execution backend; a pool or
// container/function backend can expose the same WorkerResult shape later.
export function runWorkerTask(task: WorkerTask, options: WorkerRunOptions = {}): Promise<WorkerResult> {
  if (!task || typeof task.taskId !== 'string' || !task.taskId) {
    return Promise.reject(new Fault('worker.invalid', 'task.taskId 不能为空'));
  }
  if (typeof task.runtime !== 'object' || task.runtime === null || typeof task.runtime.kind !== 'string') {
    return Promise.reject(new Fault('worker.invalid', 'task.runtime.kind 不能为空'));
  }
  if (typeof task.config !== 'object' || task.config === null || Array.isArray(task.config)) {
    return Promise.reject(new Fault('worker.invalid', 'task.config 必须是对象'));
  }
  if (!Array.isArray(task.inputs)) {
    return Promise.reject(new Fault('worker.invalid', 'task.inputs 必须是数组'));
  }
  const timeoutMs = options.timeoutMs ?? task.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new Fault('worker.invalid', 'timeoutMs 必须是正数'));
  }

  if (options.signal?.aborted) {
    return Promise.resolve({
      taskId: task.taskId,
      status: 'cancelled',
      logs: [],
      error: { code: 'run.cancelled', message: '运行已停止', retryable: false },
    });
  }

  return new Promise<WorkerResult>((resolve) => {
    const logs: WorkerLogEntry[] = [];
    let settled = false;
    let buffer = '';
    const child = spawn(process.execPath, [HOST], {
      stdio: ['pipe', 'pipe', 'ignore'],
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });

    const finish = (result: WorkerResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      try {
        child.kill();
      } catch {
        // The process may already be gone.
      }
      resolve(result);
    };

    const onAbort = (): void => {
      finish({
        taskId: task.taskId,
        status: 'cancelled',
        logs,
        error: { code: 'run.cancelled', message: '运行已停止', retryable: false },
      });
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      finish({
        taskId: task.taskId,
        status: 'failed',
        logs,
        error: { code: 'exec.timeout', message: `执行超过 ${timeoutMs} 毫秒，已停止`, retryable: true },
      });
    }, timeoutMs);

    child.on('error', (err) => {
      finish({
        taskId: task.taskId,
        status: 'failed',
        logs,
        error: { code: 'worker.unavailable', message: messageOf(err), retryable: true },
      });
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline < 0) break;
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message: WorkerEnvelope<Record<string, unknown>>;
        try {
          message = JSON.parse(line) as WorkerEnvelope<Record<string, unknown>>;
        } catch {
          finish({
            taskId: task.taskId,
            status: 'failed',
            logs,
            error: { code: 'worker.bad_output', message: 'Worker 输出了非协议内容', retryable: false },
          });
          return;
        }
        if (message.protocol !== WORKER_PROTOCOL || message.taskId !== task.taskId) continue;
        try {
          options.onEvent?.(message);
        } catch {
          // A subscriber must not break task execution.
        }
        const payload = message.payload ?? {};
        if (message.type === 'task.log') {
          logs.push({
            ...(typeof payload.level === 'string' ? { level: payload.level as WorkerLogEntry['level'] } : {}),
            message: typeof payload.message === 'string' ? payload.message : '',
            ...(typeof payload.fields === 'object' && payload.fields !== null
              ? { fields: payload.fields as Record<string, unknown> }
              : {}),
          });
        } else if (message.type === 'task.completed') {
          const outputs =
            typeof payload.outputs === 'object' && payload.outputs !== null && !Array.isArray(payload.outputs)
              ? (payload.outputs as Record<string, unknown>)
              : {};
          const metrics = asMetrics(payload.metrics);
          finish({
            taskId: task.taskId,
            status: 'succeeded',
            outputs,
            ...(metrics ? { metrics } : {}),
            logs,
          });
          return;
        } else if (message.type === 'task.failed') {
          finish({
            taskId: task.taskId,
            status: 'failed',
            logs,
            error: asErrorInfo(payload.error, 'worker.failed', 'Worker 任务失败'),
          });
          return;
        } else if (message.type === 'task.cancelled') {
          finish({
            taskId: task.taskId,
            status: 'cancelled',
            logs,
            error: asErrorInfo(payload.error, 'run.cancelled', '任务已取消'),
          });
          return;
        }
      }
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      // Allow the stdout data handler to process a final line that arrived with the close event.
      if (buffer.trim()) {
        // No trailing newline: protocol output is malformed or truncated.
        finish({
          taskId: task.taskId,
          status: 'failed',
          logs,
          error: { code: 'worker.crashed', message: `Worker 在返回结果前退出（${code ?? signal ?? 'unknown'}）`, retryable: true },
        });
        return;
      }
      finish({
        taskId: task.taskId,
        status: 'failed',
        logs,
        error: { code: 'worker.crashed', message: `Worker 在返回结果前退出（${code ?? signal ?? 'unknown'}）`, retryable: true },
      });
    });

    child.stdin.on('error', () => {});
    const assign: WorkerEnvelope<WorkerTask> = {
      protocol: WORKER_PROTOCOL,
      type: 'task.assign',
      id: newId('msg'),
      taskId: task.taskId,
      payload: task,
    };
    child.stdin.write(`${JSON.stringify(assign)}\n`);
  });
}
