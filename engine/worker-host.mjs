import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { format } from 'node:util';

const execFileAsync = promisify(execFile);
const PROTOCOL = 'wg-worker/0';
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const seqs = new Map();

// Runs Python code that defines `def main(inputs, config)`. User prints go to stderr; the final JSON goes to stdout.
const PY_WRAPPER = `
import sys, json, traceback
req = json.loads(sys.stdin.read())
code = req.get("code", "")
inputs = req.get("inputs", [])
config = req.get("config", {})
real_stdout = sys.stdout
sys.stdout = sys.stderr
try:
    ns = {"__name__": "__work_graph__"}
    exec(compile(code, "<work-graph>", "exec"), ns)
    main = ns.get("main")
    if not callable(main):
        raise RuntimeError("Python 代码需要定义 def main(inputs, config)")
    value = main(inputs, config)
    result = {"ok": True, "value": value}
except BaseException as exc:
    line = None
    for frame in traceback.extract_tb(exc.__traceback__):
        if frame.filename == "<work-graph>":
            line = frame.lineno
    result = {"ok": False, "code": "exec.error", "message": str(exc), "line": line}
finally:
    sys.stdout = real_stdout
try:
    print(json.dumps(result, ensure_ascii=False))
except TypeError as exc:
    print(json.dumps({"ok": False, "code": "exec.bad_value", "message": "返回值无法序列化为 JSON：" + str(exc)}))
`;

class TaskError extends Error {
  constructor(code, message, { retryable = false, line } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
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

function lineOf(err) {
  const stack = typeof err?.stack === 'string' ? err.stack : '';
  const match = /<anonymous>:(\d+):\d+/.exec(stack);
  return match ? Number(match[1]) : undefined;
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
    throw new TaskError(code, `HTTP ${response.status}`, { retryable });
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

function runPython(task, config) {
  return new Promise((resolve, reject) => {
    if (typeof config.code !== 'string' || !config.code.trim()) {
      reject(new TaskError('exec.error', 'python 运行时需要 config.code'));
      return;
    }
    const python =
      typeof config.python === 'string' && config.python.trim()
        ? config.python.trim()
        : process.env.WORK_GRAPH_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const timeout = typeof task.timeoutMs === 'number' && task.timeoutMs > 0 ? task.timeoutMs : 30000;
    const child = spawn(python, ['-u', '-c', PY_WRAPPER], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      finish(() =>
        reject(
          new TaskError(
            'runtime.unavailable',
            `无法启动 Python（${python}）：${err instanceof Error ? err.message : String(err)}`,
          ),
        ),
      );
    });
    child.on('close', (code) => {
      finish(() => {
        if (timedOut) {
          reject(new TaskError('exec.timeout', `执行超过 ${timeout} 毫秒，已停止`, { retryable: true }));
          return;
        }
        if (stderr.trim()) {
          for (const line of stderr.split(/\r?\n/)) {
            if (line.trim()) writeMessage(task.taskId, 'task.log', { level: 'info', message: line });
          }
        }
        const text = stdout.trim();
        if (!text) {
          reject(new TaskError('exec.error', `Python 未返回结果（退出码 ${code ?? 'unknown'}）`));
          return;
        }
        let reply;
        try {
          reply = JSON.parse(text);
        } catch {
          reject(new TaskError('worker.bad_output', 'Python 返回了非 JSON 结果'));
          return;
        }
        if (!reply || reply.ok !== true) {
          reject(
            new TaskError(
              typeof reply?.code === 'string' ? reply.code : 'exec.error',
              typeof reply?.message === 'string' ? reply.message : 'Python 执行失败',
              { ...(typeof reply?.line === 'number' ? { line: reply.line } : {}) },
            ),
          );
          return;
        }
        if (!isValue(reply.value)) {
          reject(new TaskError('exec.bad_value', '返回值必须是数字、文字或矩阵'));
          return;
        }
        resolve({ outputs: { out: reply.value } });
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ code: config.code, inputs: Array.isArray(task.inputs) ? task.inputs : [], config }));
  });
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
    else if (kind === 'python') result = await runPython(task, config);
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
