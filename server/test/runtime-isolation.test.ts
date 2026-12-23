import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Fault } from '../../engine';
import { createAppServer } from '../app';
import { ProcessConnectorRuntime } from '../connector';
import { ProjectRuntimeManager } from '../runtime';
import { LayeredSecretReader, SecretStore } from '../secretStore';

async function apiJson<T>(base: string, pathname: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${pathname}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

test('SecretStore persists secrets, resolves {{secret:...}} placeholders, and exposes keys only', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-secrets-'));
  const file = path.join(dir, 'secrets.json');
  try {
    const store = await SecretStore.open(file);
    assert.deepEqual(store.listKeys(), []);

    await store.setMany({ API_KEY: 'sk-alpha-1234', ENDPOINT_TOKEN: 'tok-beta-5678' });
    assert.deepEqual(store.listKeys(), ['API_KEY', 'ENDPOINT_TOKEN']);
    assert.equal(store.resolveRef('secret:API_KEY'), 'sk-alpha-1234');
    assert.deepEqual(
      store.resolveConfig({ headers: { Authorization: 'Bearer {{secret:API_KEY}}' } }),
      { headers: { Authorization: 'Bearer sk-alpha-1234' } },
    );

    assert.throws(() => store.resolveRef('MISSING_KEY'), (err: unknown) => err instanceof Fault && err.code === 'secret.missing');

    const reopened = await SecretStore.open(file);
    assert.deepEqual(reopened.listKeys(), ['API_KEY', 'ENDPOINT_TOKEN']);
    assert.equal(await reopened.delete('ENDPOINT_TOKEN'), true);
    assert.deepEqual(reopened.listKeys(), ['API_KEY']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('ProcessConnectorRuntime resolves project secrets and redacts them on failure', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-conn-sec-'));
  const store = await SecretStore.open(path.join(dir, 'secrets.json'));
  await store.set('API_KEY', 'sk-conn-secret-9999');

  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(String(req.headers.authorization ?? ''));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const runtime = new ProcessConnectorRuntime({
      secrets: store,
      isolation: { cwd: dir, isolateEnv: true, env: store.env() },
    });
    const out = await runtime.run({
      kind: 'httpRequest',
      driver: 'http',
      data: {
        url: `http://127.0.0.1:${port}/auth`,
        method: 'GET',
        headers: { Authorization: 'Bearer {{secret:API_KEY}}' },
        secretRefs: ['API_KEY'],
      },
      inputs: [],
      timeoutMs: 3000,
    });
    assert.equal(out, 'Bearer sk-conn-secret-9999');

    await assert.rejects(
      runtime.run({
        kind: 'httpRequest',
        driver: 'http',
        data: { url: `http://127.0.0.1:${port}/auth`, secretRefs: ['NO_SUCH_KEY'] },
        inputs: [],
        timeoutMs: 3000,
      }),
      (err: unknown) => err instanceof Fault && err.code === 'secret.missing',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('ProjectRuntimeManager isolates managed projects across storage, runs, secrets, kinds, and subprocess env/cwd', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-platform-'));
  const prevHostSecret = process.env.WG_PLATFORM_HOST_SECRET;
  process.env.WG_PLATFORM_HOST_SECRET = 'host-platform-secret';

  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const app = createAppServer(runtimes);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  try {
    // 1. Create two managed projects: one blank, one from an example template.
    const createdA = await apiJson<{ project: { id: string; name: string } }>(base, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ id: 'alpha', name: 'Alpha' }),
    });
    assert.equal(createdA.status, 201);
    assert.equal(createdA.body.project.id, 'alpha');

    const createdB = await apiJson<{ project: { id: string; name: string; template?: string } }>(base, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ id: 'beta', name: 'Beta Geo', template: 'geo-workflow' }),
    });
    assert.equal(createdB.status, 201);
    assert.equal(createdB.body.project.template, 'geo-workflow');

    // Template project has its copied graphs and kinds, and is writable.
    const detailB = await apiJson<{ state: { graphs: string[]; usecase: string | null; readOnly: boolean } }>(
      base,
      '/api/projects/beta',
    );
    assert.equal(detailB.status, 200);
    assert.equal(detailB.body.state.usecase, 'geo-workflow');
    assert.equal(detailB.body.state.readOnly, false);
    assert.ok(detailB.body.state.graphs.includes('main.wg.json'));

    // 2. Configure different secrets per project; GET returns keys only.
    const setSecA = await apiJson<{ keys: string[] }>(base, '/api/projects/alpha/secrets', {
      method: 'PUT',
      body: JSON.stringify({ secrets: { PROJECT_KEY: 'alpha-secret-value' } }),
    });
    assert.equal(setSecA.status, 200);
    assert.deepEqual(setSecA.body.keys, ['PROJECT_KEY']);

    const setSecB = await apiJson<{ keys: string[] }>(base, '/api/projects/beta/secrets', {
      method: 'PUT',
      body: JSON.stringify({ secrets: { PROJECT_KEY: 'beta-secret-value' } }),
    });
    assert.equal(setSecB.status, 200);
    assert.deepEqual(setSecB.body.keys, ['PROJECT_KEY']);

    const listSecA = await apiJson<{ keys: string[] }>(base, '/api/projects/alpha/secrets');
    assert.deepEqual(listSecA.body, { keys: ['PROJECT_KEY'] });

    // 3. Add a custom kind inside Alpha and verify it runs in Alpha's isolated cwd & env (and is invisible to Beta).
    const alphaRepo = runtimes.projectRepoDir('alpha');
    await fs.mkdir(path.join(alphaRepo, 'kinds', 'env-probe'), { recursive: true });
    await fs.writeFile(
      path.join(alphaRepo, 'kinds', 'env-probe', 'kind.json'),
      JSON.stringify({ type: 'envProbe', label: 'Env Probe', role: 'compute', inputs: [], output: 'text', defaultData: {} }),
    );
    await fs.writeFile(
      path.join(alphaRepo, 'kinds', 'env-probe', 'compute.ts'),
      `export default function compute() {
        return JSON.stringify({
          cwd: process.cwd(),
          projId: process.env.WORK_GRAPH_PROJECT_ID ?? null,
          key: process.env.PROJECT_KEY ?? null,
          host: process.env.WG_PLATFORM_HOST_SECRET ?? null
        });
      }`,
    );

    const kindsA = await apiJson<{ kinds: Array<{ type: string }> }>(base, '/api/projects/alpha/kinds');
    const kindsB = await apiJson<{ kinds: Array<{ type: string }> }>(base, '/api/projects/beta/kinds');
    assert.ok(kindsA.body.kinds.some((k) => k.type === 'envProbe'));
    assert.ok(!kindsB.body.kinds.some((k) => k.type === 'envProbe'));

    // 4. Run Alpha's graph and verify isolated env, cwd, and secret redaction on errors.
    const runA = await apiJson<{ values: Record<string, string>; errors: Record<string, string> }>(
      base,
      '/api/projects/alpha/run',
      {
        method: 'POST',
        body: JSON.stringify({
          nodes: [
            { id: 'probe', type: 'envProbe', data: {} },
            {
              id: 'leak',
              type: 'calcExec',
              data: { code: 'throw new Error("boom " + process.env.PROJECT_KEY);', timeoutMs: 3000 },
            },
          ],
          edges: [],
        }),
      },
    );
    assert.equal(runA.status, 200);
    const probeVal = JSON.parse(String(runA.body.values.probe)) as {
      cwd: string;
      projId: string | null;
      key: string | null;
      host: string | null;
    };
    assert.equal(
      await fs.realpath(probeVal.cwd),
      await fs.realpath(path.join(runtimes.projectRuntimeDir('alpha'), 'work')),
    );
    assert.equal(probeVal.projId, 'alpha');
    assert.equal(probeVal.key, 'alpha-secret-value');
    assert.equal(probeVal.host, null);
    assert.equal(runA.body.errors.leak, 'boom ***');

    // 5. Run Beta via /runs with graphPath and verify runs are strictly separated per project.
    const startedB = await apiJson<{ run: { id: string; graphPath?: string } }>(base, '/api/projects/beta/runs', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'play',
        graphPath: 'main.wg.json',
        graph: {
          nodes: [
            {
              id: 'execB',
              type: 'calcExec',
              data: { code: 'return process.env.PROJECT_KEY + ":" + process.env.WORK_GRAPH_PROJECT_ID;', timeoutMs: 3000 },
            },
          ],
          edges: [],
        },
      }),
    });
    assert.equal(startedB.status, 200);
    assert.equal(startedB.body.run.graphPath, 'main.wg.json');

    const doneB = await runtimes.forProject('beta').runManager.wait(startedB.body.run.id);
    assert.equal(doneB?.status, 'succeeded');
    assert.equal(doneB?.report?.nodes.execB?.value, 'beta-secret-value:beta');

    const runsA = await apiJson<{ runs: Array<{ id: string }> }>(base, '/api/projects/alpha/runs');
    const runsB = await apiJson<{ runs: Array<{ id: string; graphPath?: string }> }>(base, '/api/projects/beta/runs');
    assert.equal(runsA.body.runs.length, 1);
    assert.equal(runsB.body.runs.length, 1);
    assert.equal(runsB.body.runs[0]?.graphPath, 'main.wg.json');
    assert.notEqual(runsA.body.runs[0]?.id, runsB.body.runs[0]?.id);

    // 6. Delete Alpha and confirm cleanup.
    const delA = await apiJson<{ deleted: boolean }>(base, '/api/projects/alpha', { method: 'DELETE' });
    assert.equal(delA.status, 200);
    assert.equal(delA.body.deleted, true);
    const missingA = await apiJson<{ error: string }>(base, '/api/projects/alpha');
    assert.equal(missingA.status, 404);
  } finally {
    if (prevHostSecret === undefined) delete process.env.WG_PLATFORM_HOST_SECRET;
    else process.env.WG_PLATFORM_HOST_SECRET = prevHostSecret;
    await new Promise<void>((resolve) => app.close(() => resolve()));
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('ProjectRuntimeManager keeps a persistent recently-opened index capped at 6 projects', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-recent-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const app = createAppServer(runtimes);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  try {
    for (let i = 1; i <= 7; i += 1) {
      const res = await apiJson<{ project: { id: string } }>(base, '/api/projects', {
        method: 'POST',
        body: JSON.stringify({ id: `p${i}`, name: `Project ${i}` }),
      });
      assert.equal(res.status, 201);
    }

    // Only the 6 most recent projects stay in the recent index (p1 was evicted).
    const list1 = await apiJson<{ projects: Array<{ id: string }>; recent: Array<{ id: string }> }>(
      base,
      '/api/projects',
    );
    assert.equal(list1.body.projects.length, 7);
    assert.deepEqual(
      list1.body.recent.map((p) => p.id),
      ['p7', 'p6', 'p5', 'p4', 'p3', 'p2'],
    );

    // Opening p2 moves it to the front; deleting p6 removes it from the index.
    await apiJson(base, '/api/projects/p2');
    await apiJson(base, '/api/projects/p6', { method: 'DELETE' });

    const list2 = await apiJson<{ recent: Array<{ id: string }> }>(base, '/api/projects');
    assert.deepEqual(
      list2.body.recent.map((p) => p.id),
      ['p2', 'p7', 'p5', 'p4', 'p3'],
    );

    // Reopening a fresh manager restores the persisted recent index from projects.json.
    const reloaded = new ProjectRuntimeManager(dataDir);
    await reloaded.init();
    assert.deepEqual(
      reloaded.listRecentProjects().map((p) => p.id),
      ['p2', 'p7', 'p5', 'p4', 'p3'],
    );
    for (const rt of reloaded.allRuntimes()) await rt.dispose();
  } finally {
    await new Promise<void>((resolve) => app.close(() => resolve()));
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('LayeredSecretReader falls back to global secrets and lets project secrets override', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-layered-sec-'));
  try {
    const globalStore = await SecretStore.open(path.join(dir, 'global.json'));
    const projectStore = await SecretStore.open(path.join(dir, 'project.json'));
    await globalStore.setMany({ GLOBAL_KEY: 'global-only', SHARED_KEY: 'from-global' });
    await projectStore.setMany({ PROJECT_KEY: 'project-only', SHARED_KEY: 'from-project' });

    const layered = new LayeredSecretReader(projectStore, globalStore);
    assert.deepEqual(layered.listKeys(), ['GLOBAL_KEY', 'PROJECT_KEY', 'SHARED_KEY']);
    assert.equal(layered.get('GLOBAL_KEY'), 'global-only');
    assert.equal(layered.get('SHARED_KEY'), 'from-project');
    assert.deepEqual(layered.env(), {
      GLOBAL_KEY: 'global-only',
      PROJECT_KEY: 'project-only',
      SHARED_KEY: 'from-project',
    });
    assert.equal(
      layered.resolveText('{{secret:GLOBAL_KEY}}/{{secret:SHARED_KEY}}/{{secret:PROJECT_KEY}}'),
      'global-only/from-project/project-only',
    );
    assert.ok(layered.values().includes('global-only'));
    assert.ok(layered.values().includes('from-project'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Global secrets API shares keys across projects, supports project override, and redacts values', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-global-sec-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const app = createAppServer(runtimes);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  try {
    const setGlobal = await apiJson<{ keys: string[] }>(base, '/api/secrets', {
      method: 'PUT',
      body: JSON.stringify({ secrets: { GLOBAL_ONLY: 'g-val-1234', SHARED_KEY: 'g-shared-5678' } }),
    });
    assert.equal(setGlobal.status, 200);
    assert.deepEqual(setGlobal.body.keys, ['GLOBAL_ONLY', 'SHARED_KEY']);

    const listGlobal = await apiJson<{ keys: string[] }>(base, '/api/secrets');
    assert.deepEqual(listGlobal.body, { keys: ['GLOBAL_ONLY', 'SHARED_KEY'] });

    await apiJson(base, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ id: 'proj-a', name: 'Proj A' }),
    });
    await apiJson(base, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ id: 'proj-b', name: 'Proj B' }),
    });

    // Proj B overrides SHARED_KEY while Proj A relies purely on global secrets.
    await apiJson(base, '/api/projects/proj-b/secrets', {
      method: 'PUT',
      body: JSON.stringify({ secrets: { SHARED_KEY: 'b-override-9999' } }),
    });

    // Proj A's project-only secret list stays empty.
    const projASecrets = await apiJson<{ keys: string[] }>(base, '/api/projects/proj-a/secrets');
    assert.deepEqual(projASecrets.body.keys, []);

    const runA = await apiJson<{ values: Record<string, string>; errors: Record<string, string> }>(
      base,
      '/api/projects/proj-a/run',
      {
        method: 'POST',
        body: JSON.stringify({
          nodes: [
            {
              id: 'envCheck',
              type: 'calcExec',
              data: {
                code: 'return JSON.stringify({ g: process.env.GLOBAL_ONLY ?? null, s: process.env.SHARED_KEY ?? null });',
                timeoutMs: 3000,
              },
            },
            {
              id: 'leakGlobal',
              type: 'calcExec',
              data: { code: 'throw new Error("leaked " + process.env.GLOBAL_ONLY);', timeoutMs: 3000 },
            },
          ],
          edges: [],
        }),
      },
    );
    assert.equal(runA.status, 200);
    assert.deepEqual(JSON.parse(String(runA.body.values.envCheck)), {
      g: 'g-val-1234',
      s: 'g-shared-5678',
    });
    assert.equal(runA.body.errors.leakGlobal, 'leaked ***');

    const runB = await apiJson<{ values: Record<string, string> }>(base, '/api/projects/proj-b/run', {
      method: 'POST',
      body: JSON.stringify({
        nodes: [
          {
            id: 'envCheck',
            type: 'calcExec',
            data: {
              code: 'return JSON.stringify({ g: process.env.GLOBAL_ONLY ?? null, s: process.env.SHARED_KEY ?? null });',
              timeoutMs: 3000,
            },
          },
        ],
        edges: [],
      }),
    });
    assert.equal(runB.status, 200);
    assert.deepEqual(JSON.parse(String(runB.body.values.envCheck)), {
      g: 'g-val-1234',
      s: 'b-override-9999',
    });

    // Deleting a global secret removes it from subsequent runs.
    const delGlobal = await apiJson<{ deleted: boolean; keys: string[] }>(base, '/api/secrets/GLOBAL_ONLY', {
      method: 'DELETE',
    });
    assert.equal(delGlobal.status, 200);
    assert.equal(delGlobal.body.deleted, true);
    assert.deepEqual(delGlobal.body.keys, ['SHARED_KEY']);

    const runAAfterDelete = await apiJson<{ values: Record<string, string> }>(base, '/api/projects/proj-a/run', {
      method: 'POST',
      body: JSON.stringify({
        nodes: [
          {
            id: 'envCheck',
            type: 'calcExec',
            data: {
              code: 'return JSON.stringify({ g: process.env.GLOBAL_ONLY ?? null, s: process.env.SHARED_KEY ?? null });',
              timeoutMs: 3000,
            },
          },
        ],
        edges: [],
      }),
    });
    assert.equal(runAAfterDelete.status, 200);
    assert.deepEqual(JSON.parse(String(runAAfterDelete.body.values.envCheck)), {
      g: null,
      s: 'g-shared-5678',
    });
  } finally {
    await new Promise<void>((resolve) => app.close(() => resolve()));
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
