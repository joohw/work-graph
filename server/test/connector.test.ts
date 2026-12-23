import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Fault, MemoryRunStore, RunManager, type GraphRecord, type Host } from '../../engine';
import { ProcessConnectorRuntime } from '../connector';

const host: Host = {
  readModule: (file) => {
    throw new Error(`no module ${file}`);
  },
  kinds: allKinds(),
  readWeights: (file) => {
    throw new Error(`no weights ${file}`);
  },
};

test('a run executes httpRequest through the process connector runtime', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`ok:${req.url}`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const runs = new RunManager({ store: new MemoryRunStore(), host, connector: new ProcessConnectorRuntime() });
    const graph: GraphRecord = {
      nodes: [
        {
          id: 'req',
          type: 'httpRequest',
          position: { x: 0, y: 0 },
          data: { url: `http://127.0.0.1:${port}/hello`, method: 'GET', timeoutMs: 2000 },
        },
      ],
      edges: [],
    };
    const run = await runs.start('play', graph);
    const done = await runs.wait(run.id);
    assert.equal(done?.status, 'succeeded');
    assert.equal(done?.report?.nodes.req?.state, 'done');
    assert.equal(done?.report?.nodes.req?.value, 'ok:/hello');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('a connector configuration error fails the run with the connector error code', async () => {
  const runs = new RunManager({ store: new MemoryRunStore(), host, connector: new ProcessConnectorRuntime() });
  const graph: GraphRecord = {
    nodes: [{ id: 'req', type: 'httpRequest', position: { x: 0, y: 0 }, data: { url: '' } }],
    edges: [],
  };
  const done = await runs.wait((await runs.start('play', graph)).id);
  assert.equal(done?.status, 'failed');
  assert.equal(done?.report?.nodes.req?.error?.code, 'connector.config');
});

test('ProcessConnectorRuntime retries retryable failures with the same idempotency key', async () => {
  let calls = 0;
  const keys: Array<string | undefined> = [];
  const server = createServer((req, res) => {
    calls += 1;
    keys.push(typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined);
    if (calls < 3) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('try again');
    } else {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const runtime = new ProcessConnectorRuntime();
    const value = await runtime.run({
      kind: 'httpRequest',
      driver: 'http',
      operation: 'request',
      data: { url: `http://127.0.0.1:${port}/flaky`, method: 'POST', body: 'x' },
      inputs: [],
      timeoutMs: 2000,
      retry: { maxAttempts: 3, backoffMs: 5 },
      idempotency: 'key',
    });
    assert.equal(value, 'ok');
    assert.equal(calls, 3);
    assert.equal(new Set(keys).size, 1);
    assert.match(keys[0] ?? '', /^idem-/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('ProcessConnectorRuntime does not retry non-retryable failures', async () => {
  let calls = 0;
  const server = createServer((_req, res) => {
    calls += 1;
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('missing');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const runtime = new ProcessConnectorRuntime();
    await assert.rejects(
      runtime.run({
        kind: 'httpRequest',
        driver: 'http',
        operation: 'request',
        data: { url: `http://127.0.0.1:${port}/missing` },
        inputs: [],
        timeoutMs: 2000,
        retry: { maxAttempts: 3, backoffMs: 5 },
      }),
      (err: unknown) => err instanceof Fault && err.code === 'connector.http_status',
    );
    assert.equal(calls, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('ProcessConnectorRuntime stops retry backoff when the run is aborted', async () => {
  let calls = 0;
  const controller = new AbortController();
  const server = createServer((_req, res) => {
    calls += 1;
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('down');
    setTimeout(() => controller.abort(), 20);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const runtime = new ProcessConnectorRuntime();
    const started = Date.now();
    await assert.rejects(
      runtime.run({
        kind: 'httpRequest',
        driver: 'http',
        operation: 'request',
        data: { url: `http://127.0.0.1:${port}/down` },
        inputs: [],
        timeoutMs: 2000,
        retry: { maxAttempts: 5, backoffMs: 1000 },
        signal: controller.signal,
      }),
      (err: unknown) => err instanceof Fault && err.code === 'run.cancelled',
    );
    assert.equal(calls, 1);
    assert.ok(Date.now() - started < 900);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('ProcessConnectorRuntime honors HTTP 429 retry_after hints and surfaces JSON detail on exhaustion', async () => {
  let calls = 0;
  const server = createServer((_req, res) => {
    calls += 1;
    if (calls === 1) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Request was throttled', retry_after: 0.1 }));
    } else {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok-after-limit');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const runtime = new ProcessConnectorRuntime();
    const started = Date.now();
    const value = await runtime.run({
      kind: 'httpRequest',
      driver: 'http',
      operation: 'request',
      data: { url: `http://127.0.0.1:${port}/limited`, method: 'POST', body: 'hi' },
      inputs: [],
      timeoutMs: 3000,
      retry: { maxAttempts: 2, backoffMs: 5 },
    });
    assert.equal(value, 'ok-after-limit');
    assert.equal(calls, 2);
    assert.ok(Date.now() - started >= 350);

    calls = 0;
    const exhaustedServer = createServer((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Rate limit exceeded' }));
    });
    await new Promise<void>((resolve) => exhaustedServer.listen(0, '127.0.0.1', resolve));
    const exhaustedPort = (exhaustedServer.address() as AddressInfo).port;
    try {
      await assert.rejects(
        runtime.run({
          kind: 'httpRequest',
          driver: 'http',
          operation: 'request',
          data: { url: `http://127.0.0.1:${exhaustedPort}/limited` },
          inputs: [],
          timeoutMs: 3000,
          retry: { maxAttempts: 1, backoffMs: 0 },
        }),
        (err: unknown) =>
          err instanceof Fault && err.code === 'connector.rate_limited' && err.message.includes('Rate limit exceeded'),
      );
    } finally {
      await new Promise<void>((resolve) => exhaustedServer.close(() => resolve()));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
