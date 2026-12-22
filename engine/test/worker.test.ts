import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { runWorkerTask, type WorkerTask } from '../index';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withHttpServer(run: (base: string) => Promise<void>): Promise<void> {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    if (req.url === '/echo') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`${req.method} ${req.headers['x-test'] ?? ''} ${body}`);
    } else if (req.url === '/fail') {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('boom');
    } else if (req.url === '/rate') {
      res.writeHead(429, { 'content-type': 'text/plain' });
      res.end('limit');
    } else if (req.url === '/slow') {
      await sleep(300);
      if (!res.writableEnded) res.end('late');
    } else {
      res.writeHead(404);
      res.end('missing');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function task(partial: Partial<WorkerTask>): WorkerTask {
  return {
    taskId: 'task-1',
    runtime: { kind: 'node' },
    config: {},
    inputs: [],
    timeoutMs: 2000,
    ...partial,
  };
}

test('a process worker executes an HTTP connector task and reports metrics', async () => {
  await withHttpServer(async (base) => {
    const events: string[] = [];
    const result = await runWorkerTask(
      task({
        runtime: { kind: 'http' },
        config: { url: `${base}/echo`, method: 'POST', headers: { 'x-test': 'ok' } },
        inputs: ['hello'],
      }),
      { onEvent: (event) => events.push(event.type) },
    );
    assert.equal(result.status, 'succeeded');
    assert.equal(result.outputs?.out, 'POST ok hello');
    assert.equal(result.metrics?.http_status, 200);
    assert.ok(events.includes('task.started'));
    assert.ok(events.includes('task.completed'));
  });
});

test('an HTTP error status maps to a connector error with retryability', async () => {
  await withHttpServer(async (base) => {
    const failed = await runWorkerTask(
      task({ runtime: { kind: 'http' }, config: { url: `${base}/fail` } }),
    );
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error?.code, 'connector.http_status');
    assert.equal(failed.error?.message, 'HTTP 500');
    assert.equal(failed.error?.retryable, true);

    const rate = await runWorkerTask(task({ runtime: { kind: 'http' }, config: { url: `${base}/rate` } }));
    assert.equal(rate.status, 'failed');
    assert.equal(rate.error?.code, 'connector.rate_limited');
    assert.equal(rate.error?.retryable, true);
  });
});

test('a slow worker task times out and is killed before the server responds', async () => {
  await withHttpServer(async (base) => {
    const started = Date.now();
    const result = await runWorkerTask(
      task({ runtime: { kind: 'http' }, config: { url: `${base}/slow` }, timeoutMs: 80 }),
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'exec.timeout');
    assert.equal(result.error?.retryable, true);
    assert.ok(Date.now() - started < 1200);
  });
});

test('an aborted worker task resolves cancelled', async () => {
  await withHttpServer(async (base) => {
    const controller = new AbortController();
    const run = runWorkerTask(task({ runtime: { kind: 'http' }, config: { url: `${base}/slow` }, timeoutMs: 2000 }), {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 30);
    const result = await run;
    assert.equal(result.status, 'cancelled');
    assert.equal(result.error?.code, 'run.cancelled');
  });
});

test('node worker runtime returns values, captures logs, and reports code errors', async () => {
  const ok = await runWorkerTask(
    task({
      runtime: { kind: 'node' },
      config: { code: 'console.log("working"); return inputs[0] * 2;' },
      inputs: [3],
    }),
  );
  assert.equal(ok.status, 'succeeded');
  assert.equal(ok.outputs?.out, 6);
  assert.equal(ok.logs.length, 1);
  assert.equal(ok.logs[0].level, 'info');
  assert.equal(ok.logs[0].message, 'working');

  const failed = await runWorkerTask(
    task({ runtime: { kind: 'node' }, config: { code: 'const x = 1;\nthrow new Error("boom");' } }),
  );
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, 'exec.error');
  assert.equal(failed.error?.message, 'boom');
  assert.ok((failed.error?.line ?? 0) >= 2);

  const bad = await runWorkerTask(task({ runtime: { kind: 'node' }, config: { code: 'return { a: 1 };' } }));
  assert.equal(bad.status, 'failed');
  assert.equal(bad.error?.code, 'exec.bad_value');
});

test('python worker runtime runs main(inputs, config), captures prints, and reports code errors', async () => {
  const ok = await runWorkerTask(
    task({
      runtime: { kind: 'python' },
      config: { code: 'def main(inputs, config):\n    print("py-log")\n    return inputs[0] * 3\n' },
      inputs: [7],
    }),
  );
  assert.equal(ok.status, 'succeeded');
  assert.equal(ok.outputs?.out, 21);
  assert.ok(ok.logs.some((entry) => entry.message.includes('py-log')));

  const failed = await runWorkerTask(
    task({
      runtime: { kind: 'python' },
      config: { code: 'def main(inputs, config):\n    raise ValueError("pboom")\n' },
    }),
  );
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, 'exec.error');
  assert.match(failed.error?.message ?? '', /pboom/);
  assert.ok((failed.error?.line ?? 0) >= 2);

  const bad = await runWorkerTask(
    task({ runtime: { kind: 'python' }, config: { code: 'def main(inputs, config):\n    return {"a": 1}\n' } }),
  );
  assert.equal(bad.status, 'failed');
  assert.equal(bad.error?.code, 'exec.bad_value');
});

test('cli worker runtime runs an argv command without a shell', async () => {
  const ok = await runWorkerTask(
    task({
      runtime: { kind: 'cli' },
      config: { command: process.execPath, args: ['-e', 'process.stdout.write("cli-ok")'] },
    }),
  );
  assert.equal(ok.status, 'succeeded');
  assert.equal(ok.outputs?.out, 'cli-ok');

  const failed = await runWorkerTask(
    task({
      runtime: { kind: 'cli' },
      config: { command: process.execPath, args: ['-e', 'process.exit(3)'] },
    }),
  );
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, 'exec.error');
});

test('unknown worker runtimes and invalid tasks are refused', async () => {
  const unsupported = await runWorkerTask(task({ runtime: { kind: 'container' } }));
  assert.equal(unsupported.status, 'failed');
  assert.equal(unsupported.error?.code, 'runtime.unsupported');

  await assert.rejects(runWorkerTask(task({ taskId: '' })), /task\.taskId/);
  await assert.rejects(runWorkerTask(task({ runtime: { kind: 'http' }, config: [] as never })), /task\.config/);
  await assert.rejects(runWorkerTask(task({ timeoutMs: 0 })), /timeoutMs/);
});
