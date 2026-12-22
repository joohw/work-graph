import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { MemoryRunStore, RunManager, type GraphRecord, type Host } from '../../engine';
import { ProcessConnectorRuntime } from '../connector';

const host: Host = {
  readModule: (file) => {
    throw new Error(`no module ${file}`);
  },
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
