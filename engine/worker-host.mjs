import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { format } from 'node:util';

const execFileAsync = promisify(execFile);
const PROTOCOL = 'wg-worker/0';
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const seqs = new Map();

class TaskError extends Error {
  constructor(code, message, { retryable = false, retryAfterMs, line } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
    if (line !== undefined) this.line = line;
  }
}

function writeMessage(taskId, type, payload) {
  const seq = (seqs.get(taskId) ?? 0) + 1;
  seqs.set(taskId, seq);
  const envelope = {
    protocol: PROTOCOL,
    type,
    id: `msg-${randomUUID().slice(0, 8)}`,
    taskId,
    seq,
    payload,
  };
  process.stdout.write(`${JSON.stringify(envelope)}\n`);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMatrix(value) {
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

function isValue(value) {
  if (typeof value === 'string') return true;
  if (typeof value === 'number' && Number.isFinite(value)) return true;
  return isMatrix(value);
}

function lineOf(err, fileHint) {
  const stack = typeof err?.stack === 'string' ? err.stack : '';
  if (fileHint) {
    const escaped = fileHint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fileMatch = new RegExp(`${escaped}:(\\d+):\\d+`).exec(stack);
    if (fileMatch) return Number(fileMatch[1]);
    const pathPart = fileHint.replace(/^file:\/+/, '');
    const escapedPath = pathPart.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pathMatch = new RegExp(`${escapedPath}:(\\d+):\\d+`).exec(stack);
    if (pathMatch) return Number(pathMatch[1]);
  }
  for (const line of stack.split('\n').slice(1)) {
    if (line.includes('worker-host.mjs') || line.includes('node:internal')) continue;
    const frameMatch = /:(\d+):\d+\)?$/.exec(line.trim());
    if (frameMatch) return Number(frameMatch[1]);
  }
  const match = /<anonymous>:(\d+):\d+/.exec(stack);
  return match ? Number(match[1]) : undefined;
}

async function runKind(task, config) {
  const moduleUrl = typeof config.moduleUrl === 'string' ? config.moduleUrl : '';
  if (!moduleUrl) throw new TaskError('kind.invalid', 'kind 运行时缺少 moduleUrl');
  let mod;
  try {
    mod = await import(moduleUrl);
  } catch (err) {
    throw new TaskError('kind.load_error', err instanceof Error ? err.message : String(err), {
      line: lineOf(err, moduleUrl),
    });
  }
  const fn = typeof mod.default === 'function' ? mod.default : typeof mod.compute === 'function' ? mod.compute : null;
  if (!fn) throw new TaskError('kind.invalid', 'compute 模块必须导出默认函数或 compute 函数');
  const data = isObject(config.data) ? config.data : {};
  const inputs = Array.isArray(task.inputs) ? task.inputs : [];
  const ctx = {
    timeoutMs: typeof task.timeoutMs === 'number' ? task.timeoutMs : 10000,
    log: (...args) => console.log(...args),
  };
  let value;
  try {
    value = await fn(data, inputs, ctx);
  } catch (err) {
    if (err instanceof TaskError) throw err;
    throw new TaskError('compute.failed', err instanceof Error ? err.message : String(err), {
      line: lineOf(err, moduleUrl),
    });
  }
  if (value === undefined) throw new TaskError('compute.failed', 'compute 没有返回值');
  if (!isValue(value)) throw new TaskError('compute.bad_value', '返回值必须是数字、文字或矩阵');
  return { outputs: { out: value } };
}

async function runNode(task, config) {
  if (typeof config.code !== 'string' || !config.code.trim()) {
    throw new TaskError('exec.error', 'node 运行时需要 config.code');
  }
  let fn;
  try {
    fn = new AsyncFunction('inputs', 'config', config.code);
  } catch (err) {
    throw new TaskError('exec.error', err instanceof Error ? err.message : String(err), { line: lineOf(err) });
  }
  let value;
  try {
    value = await fn(Array.isArray(task.inputs) ? task.inputs : [], config);
  } catch (err) {
    if (err instanceof TaskError) throw err;
    throw new TaskError('exec.error', err instanceof Error ? err.message : String(err), { line: lineOf(err) });
  }
  if (value === undefined) throw new TaskError('exec.no_return', '执行代码没有 return 结果');
  if (!isValue(value)) throw new TaskError('exec.bad_value', '返回值必须是数字、文字或矩阵');
  return { outputs: { out: value } };
}

async function runHttp(task, config) {
  const url = typeof config.url === 'string' ? config.url.trim() : '';
  if (!url) throw new TaskError('connector.config', 'HTTP 请求缺少 url');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new TaskError('connector.config', `HTTP 请求 url 无效：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TaskError('connector.config', 'HTTP 请求只支持 http/https');
  }
  const method =
    typeof config.method === 'string' && config.method.trim() ? config.method.trim().toUpperCase() : 'GET';
  const headers = {};
  if (isObject(config.headers)) {
    for (const [key, value] of Object.entries(config.headers)) {
      if (typeof value === 'string') headers[key] = value;
    }
  }
  if (
    task.idempotencyKey &&
    !Object.keys(headers).some((key) => key.toLowerCase() === 'idempotency-key')
  ) {
    headers['Idempotency-Key'] = task.idempotencyKey;
  }
  let body;
  if (typeof config.body === 'string' && config.body !== '') body = config.body;
  else if (typeof task.inputs?.[0] === 'string' && task.inputs[0] !== '') body = task.inputs[0];

  const init = { method, headers };
  if (body !== undefined && method !== 'GET' && method !== 'HEAD') init.body = body;

  let response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    throw new TaskError('connector.network', err instanceof Error ? err.message : String(err), { retryable: true });
  }
  let text;
  try {
    text = await response.text();
  } catch (err) {
    throw new TaskError('connector.network', err instanceof Error ? err.message : String(err), { retryable: true });
  }
  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    const code = response.status === 429 ? 'connector.rate_limited' : 'connector.http_status';
    let detail = '';
    let retryAfterMs;
    try {
      const parsedBody = JSON.parse(text);
      if (isObject(parsedBody)) {
        const msg =
          typeof parsedBody.detail === 'string'
            ? parsedBody.detail
            : typeof parsedBody.message === 'string'
              ? parsedBody.message
              : typeof parsedBody.error === 'string'
                ? parsedBody.error
                : isObject(parsedBody.error) && typeof parsedBody.error.message === 'string'
                  ? parsedBody.error.message
                  : '';
        if (msg.trim()) detail = msg.trim().slice(0, 240);
        if (typeof parsedBody.retry_after === 'number' && Number.isFinite(parsedBody.retry_after) && parsedBody.retry_after > 0) {
          retryAfterMs = Math.ceil(parsedBody.retry_after * 1000);
        }
      }
    } catch {
      // Non-JSON error body; keep status summary.
    }
    const headerRetryAfter = response.headers.get('retry-after');
    if (headerRetryAfter) {
      const secs = Number(headerRetryAfter);
      if (Number.isFinite(secs) && secs > 0) {
        retryAfterMs = Math.ceil(secs * 1000);
      } else {
        const dateMs = Date.parse(headerRetryAfter);
        if (Number.isFinite(dateMs) && dateMs > Date.now()) {
          retryAfterMs = dateMs - Date.now();
        }
      }
    }
    throw new TaskError(code, detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`, {
      retryable,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }
  return { outputs: { out: text }, metrics: { http_status: response.status } };
}

async function runCli(task, config) {
  let command;
  let args = [];
  if (Array.isArray(config.command)) {
    if (config.command.length === 0 || !config.command.every((x) => typeof x === 'string')) {
      throw new TaskError('connector.config', 'cli.command 必须是非空字符串数组');
    }
    command = config.command[0];
    args = config.command.slice(1);
  } else if (typeof config.command === 'string' && config.command.trim()) {
    command = config.command;
  } else {
    throw new TaskError('connector.config', 'cli 运行时需要 config.command');
  }
  if (config.args !== undefined) {
    if (!Array.isArray(config.args) || !config.args.every((x) => typeof x === 'string')) {
      throw new TaskError('connector.config', 'cli.args 必须是字符串数组');
    }
    args = [...args, ...config.args];
  }
  const env = { ...process.env };
  if (isObject(config.env)) {
    for (const [key, value] of Object.entries(config.env)) {
      if (typeof value === 'string') env[key] = value;
    }
  }
  const timeout = typeof task.timeoutMs === 'number' && task.timeoutMs > 0 ? task.timeoutMs : 30000;
  try {
    const { stdout } = await execFileAsync(command, args, {
      env,
      timeout,
      maxBuffer: 10 * 1024 * 1024,
      ...(typeof config.cwd === 'string' ? { cwd: config.cwd } : {}),
    });
    return { outputs: { out: String(stdout).replace(/\r?\n$/, '') } };
  } catch (err) {
    if (err && err.killed) throw new TaskError('exec.timeout', '命令执行超时', { retryable: true });
    if (err instanceof Error) {
      const code = err.code;
      throw new TaskError('exec.error', `${err.message}${code !== undefined ? ` (${String(code)})` : ''}`);
    }
    throw new TaskError('exec.error', String(err));
  }
}

async function handleTask(task) {
  const taskId = task.taskId;
  const originals = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  const capture = (level) => (...args) => {
    writeMessage(taskId, 'task.log', { level, message: format(...args) });
  };
  console.log = capture('info');
  console.info = capture('info');
  console.warn = capture('warn');
  console.error = capture('error');
  console.debug = capture('debug');
  writeMessage(taskId, 'task.started', { at: Date.now() });
  try {
    const kind = task.runtime?.kind;
    const config = isObject(task.config) ? task.config : {};
    let result;
    if (kind === 'http') result = await runHttp(task, config);
    else if (kind === 'node') result = await runNode(task, config);
    else if (kind === 'cli') result = await runCli(task, config);
    else if (kind === 'kind') result = await runKind(task, config);
    else throw new TaskError('runtime.unsupported', `不支持的 Worker 运行时：${String(kind)}`);
    writeMessage(taskId, 'task.completed', {
      outputs: result.outputs ?? {},
      ...(result.metrics ? { metrics: result.metrics } : {}),
    });
  } catch (err) {
    const error =
      err instanceof TaskError
        ? {
            code: err.code,
            message: err.message,
            retryable: err.retryable,
            ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
            ...(err.line !== undefined ? { line: err.line } : {}),
          }
        : {
            code: 'exec.error',
            message: err instanceof Error ? err.message : String(err),
            retryable: false,
          };
    writeMessage(taskId, 'task.failed', { error });
  } finally {
    console.log = originals.log;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
    console.debug = originals.debug;
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();
input.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message?.protocol !== PROTOCOL || message.type !== 'task.assign' || !message.payload?.taskId) return;
  const task = message.payload;
  chain = chain.then(() => handleTask(task));
});
input.on('close', () => {
  chain.finally(() => process.exit(0));
});
