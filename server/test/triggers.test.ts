import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createAppServer } from '../app';
import { ProjectRuntimeManager } from '../runtime';

test('managed projects default to edit mode, block webhooks until run mode, and isolate trigger branches', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-triggers-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const server = createAppServer(runtimes);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const writerHeaders = { 'x-wg-client-id': 'writer-1', 'content-type': 'application/json' };

  try {
    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ name: 'Trigger Project' }),
    });
    assert.equal(createRes.status, 201);
    const { project } = (await createRes.json()) as { project: { id: string } };

    // Acquire writer lease and save a graph with a webhook trigger branch and an independent timer branch.
    const leaseRes = await fetch(`${baseUrl}/api/projects/${project.id}/lease/acquire`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ clientId: 'writer-1' }),
    });
    assert.equal(leaseRes.status, 200);

    const graphDoc = {
      format: 'work-graph',
      version: 1,
      nodes: [
        { id: 'hook1', type: 'triggerWebhook', position: { x: 0, y: 0 }, data: { token: 'secret-1' } },
        {
          id: 'exHook',
          type: 'calcExec',
          position: { x: 300, y: 0 },
          data: { code: 'const p = JSON.parse(inputs[0]); return `${p.method}:${p.body.msg}`;' },
        },
        { id: 'timer1', type: 'triggerTimer', position: { x: 0, y: 200 }, data: { intervalSec: 60, enabled: true } },
        {
          id: 'exTimer',
          type: 'calcExec',
          position: { x: 300, y: 200 },
          data: { code: 'return "timer-ran";' },
        },
      ],
      edges: [
        { id: 'e1', source: 'hook1', target: 'exHook', sourceHandle: null, targetHandle: 'in-0' },
        { id: 'e2', source: 'timer1', target: 'exTimer', sourceHandle: null, targetHandle: 'in-0' },
      ],
    };
    const saveRes = await fetch(`${baseUrl}/api/projects/${project.id}/graph`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ path: 'main.wg.json', document: graphDoc }),
    });
    assert.equal(saveRes.status, 200);

    // Default mode must be 'edit'.
    const modeRes = await fetch(`${baseUrl}/api/projects/${project.id}/mode`);
    assert.equal(modeRes.status, 200);
    assert.deepEqual(await modeRes.json(), { mode: 'edit' });

    // Webhook must refuse in edit mode (409).
    const refusedHook = await fetch(`${baseUrl}/api/projects/${project.id}/hooks/hook1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wg-webhook-token': 'secret-1' },
      body: JSON.stringify({ msg: 'hello' }),
    });
    assert.equal(refusedHook.status, 409);

    // Switch to 'run' mode opens a single persistent session runId.
    const switchRun = await fetch(`${baseUrl}/api/projects/${project.id}/mode`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ mode: 'run' }),
    });
    assert.equal(switchRun.status, 200);
    const switchRunJson = (await switchRun.json()) as { mode: string; run?: { id: string; status: string } };
    assert.equal(switchRunJson.mode, 'run');
    assert.ok(switchRunJson.run?.id);
    assert.equal(switchRunJson.run?.status, 'running');
    const sessionId = switchRunJson.run!.id;

    // Wrong token is rejected with 401.
    const badToken = await fetch(`${baseUrl}/api/projects/${project.id}/hooks/hook1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wg-webhook-token': 'wrong' },
      body: JSON.stringify({ msg: 'hello' }),
    });
    assert.equal(badToken.status, 401);

    // Valid webhook request runs only hook1 -> exHook inside the same session runId and leaves timer1 -> exTimer waiting.
    const okHook = await fetch(`${baseUrl}/api/projects/${project.id}/hooks/hook1?wait=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wg-webhook-token': 'secret-1' },
      body: JSON.stringify({ msg: 'hello' }),
    });
    assert.equal(okHook.status, 200);
    const hookJson = (await okHook.json()) as {
      ok: boolean;
      runId: string;
      status: string;
      report: { nodes: Record<string, { state: string; value?: unknown }> };
    };
    assert.equal(hookJson.ok, true);
    assert.equal(hookJson.runId, sessionId);
    assert.equal(hookJson.status, 'running');
    assert.equal(hookJson.report.nodes.exHook?.value, 'POST:hello');
    assert.equal(hookJson.report.nodes.timer1?.state, 'waiting');
    assert.equal(hookJson.report.nodes.exTimer?.state, 'waiting');

    // Switching back to edit mode ends the session runId and pauses webhooks again.
    const switchEdit = await fetch(`${baseUrl}/api/projects/${project.id}/mode`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ mode: 'edit' }),
    });
    assert.equal(switchEdit.status, 200);
    const switchEditJson = (await switchEdit.json()) as { mode: string; run?: { id: string; status: string } };
    assert.equal(switchEditJson.mode, 'edit');
    assert.equal(switchEditJson.run?.id, sessionId);
    assert.equal(switchEditJson.run?.status, 'succeeded');

    const runsListRes = await fetch(`${baseUrl}/api/projects/${project.id}/runs`);
    const runsListJson = (await runsListRes.json()) as { runs: Array<{ id: string }> };
    assert.equal(runsListJson.runs.length, 1);
    assert.equal(runsListJson.runs[0]?.id, sessionId);

    const pausedHook = await fetch(`${baseUrl}/api/projects/${project.id}/hooks/hook1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wg-webhook-token': 'secret-1' },
      body: JSON.stringify({ msg: 'again' }),
    });
    assert.equal(pausedHook.status, 409);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('TimerScheduler fires enabled timer triggers under mocked timers only in run mode', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'], now: 1_700_000_000_000 });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-timer-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();

  try {
    const meta = await runtimes.createProject({ name: 'Timer Proj' });
    const runtime = runtimes.forProject(meta.id);
    const graphFile = path.join(runtime.repoDir!, 'main.wg.json');
    await fs.writeFile(
      graphFile,
      JSON.stringify({
        format: 'work-graph',
        version: 1,
        nodes: [{ id: 'timer1', type: 'triggerTimer', data: { intervalSec: 10, enabled: true } }],
        edges: [],
      }),
    );

    const startedIds: string[] = [];
    let notifyFirst: (() => void) | null = null;
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirst = resolve;
    });
    const unsubscribe = runtime.subscribeRuns((ev) => {
      if (ev.type === 'run.started') {
        startedIds.push(ev.run.id);
        notifyFirst?.();
      }
    });

    // In edit mode, ticking does not fire.
    t.mock.timers.tick(25_000);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    assert.equal(startedIds.length, 0);

    // Switching to run mode arms runtime.triggers; ticking 10s fires once.
    runtime.setMode('run');
    t.mock.timers.tick(10_000);
    await firstStarted;
    assert.equal(startedIds.length, 1);

    // Switching back to edit clears scheduled timers.
    runtime.setMode('edit');
    t.mock.timers.tick(30_000);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    assert.equal(startedIds.length, 1);

    unsubscribe();
  } finally {
    t.mock.timers.reset();
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('triggerExit automatically transitions project mode from run back to edit', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-exit-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const server = createAppServer(runtimes);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const writerHeaders = { 'x-wg-client-id': 'writer-1', 'content-type': 'application/json' };

  try {
    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ name: 'Exit Project' }),
    });
    const { project } = (await createRes.json()) as { project: { id: string } };
    await fetch(`${baseUrl}/api/projects/${project.id}/lease/acquire`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ clientId: 'writer-1' }),
    });

    const graphDoc = {
      format: 'work-graph',
      version: 1,
      nodes: [
        { id: 'txt1', type: 'calcText', position: { x: 0, y: 0 }, data: { value: 'go' } },
        { id: 'exit1', type: 'triggerExit', position: { x: 300, y: 0 }, data: { onlyTruthy: true } },
      ],
      edges: [{ id: 'e1', source: 'txt1', target: 'exit1', sourceHandle: null, targetHandle: 'in' }],
    };
    await fetch(`${baseUrl}/api/projects/${project.id}/graph`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ path: 'main.wg.json', document: graphDoc }),
    });
    const modeSwitch = await fetch(`${baseUrl}/api/projects/${project.id}/mode`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({ mode: 'run' }),
    });
    const { run: sessionRun } = (await modeSwitch.json()) as { run: { id: string } };

    const runRes = await fetch(`${baseUrl}/api/projects/${project.id}/runs`, {
      method: 'POST',
      headers: writerHeaders,
      body: JSON.stringify({
        mode: 'play',
        graph: graphDoc,
        sessionId: sessionRun.id,
        trigger: { nodeId: 'txt1' },
      }),
    });
    assert.equal(runRes.status, 200);
    await runtimes.forProject(project.id).runManager.wait(sessionRun.id);
    // Allow notifyRunStarted post-wait listener to switch runtime mode back to 'edit'.
    for (let i = 0; i < 10; i++) await Promise.resolve();

    const modeRes = await fetch(`${baseUrl}/api/projects/${project.id}/mode`);
    assert.deepEqual(await modeRes.json(), { mode: 'edit' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
