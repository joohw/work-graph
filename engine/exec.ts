import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildIsolatedEnv, redactText, type ExecutionIsolation } from './isolation';
import { Fault, type Value } from './types';
import { isMatrix, trimFloat } from './values';

// User code runs in its own process, so a loop that never ends can be stopped and a crash fails only its node.
const CHILD = fileURLToPath(new URL('./exec-child.mjs', import.meta.url));

interface Reply {
  ok: boolean;
  hasValue?: boolean;
  value?: unknown;
  message?: string;
  line?: number;
}

export function runExec(
  code: string,
  inputs: Value[],
  timeoutMs: number,
  signal?: AbortSignal,
  isolation: ExecutionIsolation = {},
): Promise<Value> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Fault('run.cancelled', '运行已停止'));
      return;
    }
    const env = isolation.isolateEnv
      ? buildIsolatedEnv({ env: isolation.env, workDir: isolation.cwd })
      : isolation.env
        ? { ...process.env, ...isolation.env }
        : process.env;
    const child = spawn(process.execPath, [CHILD], {
      stdio: ['pipe', 'pipe', 'ignore'],
      ...(isolation.cwd ? { cwd: isolation.cwd } : {}),
      env,
    });
    let stdout = '';
    let timedOut = false;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      child.kill();
    };
    signal?.addEventListener('abort', stop, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', stop);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    // The child may exit before it reads its input; the close handler reports that.
    child.stdin.on('error', () => {});
    child.on('error', (err) => {
      clearTimeout(timer);
      cleanup();
      reject(new Fault(cancelled ? 'run.cancelled' : 'exec.error', cancelled ? '运行已停止' : err.message));
    });
    child.on('close', () => {
      clearTimeout(timer);
      cleanup();
      if (cancelled) {
        reject(new Fault('run.cancelled', '运行已停止'));
        return;
      }
      if (timedOut) {
        reject(new Fault('exec.timeout', `执行超过 ${timeoutMs} 毫秒，已停止`));
        return;
      }
      try {
        resolve(valueOf(stdout, isolation.redact));
      } catch (err) {
        reject(err);
      }
    });
    child.stdin.end(JSON.stringify({ code, inputs }));
  });
}

function valueOf(stdout: string, redact?: readonly string[]): Value {
  let reply: Reply;
  try {
    reply = JSON.parse(stdout) as Reply;
  } catch {
    throw new Fault('exec.error', '执行进程异常退出');
  }
  if (!reply.ok) throw new Fault('exec.error', redactText(reply.message ?? '执行失败', redact), reply.line);
  if (!reply.hasValue) throw new Fault('exec.no_return', '执行代码没有 return 结果');
  return valueFrom(reply.value);
}

function valueFrom(v: unknown): Value {
  if (typeof v === 'number' && Number.isFinite(v)) return trimFloat(v);
  if (typeof v === 'string') return v;
  if (isMatrix(v)) return v;
  throw new Fault('exec.bad_value', '返回值必须是数字、文字或矩阵');
}
