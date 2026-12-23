import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Fault } from '../../engine';
import { createAppServer } from '../app';
import { ProjectLeaseManager, type LeaseEvent } from '../lease';
import { ProjectRuntimeManager } from '../runtime';

test('ProjectLeaseManager grants active lease to first client, blocks others, and expires on missed heartbeats', () => {
  let time = 1000;
  const leases = new ProjectLeaseManager({ leaseTtlMs: 5000, requestTtlMs: 10_000, now: () => time });

  const events: LeaseEvent[] = [];
  leases.subscribe((ev) => events.push(ev));

  const a = leases.acquire('client-a', 'Machine A');
  assert.equal(a.granted, true);
  assert.equal(a.snapshot.holder?.clientId, 'client-a');
  leases.assertCanWrite('client-a');

  const b = leases.acquire('client-b', 'Machine B');
  assert.equal(b.granted, false);
  assert.equal(b.snapshot.holder?.clientId, 'client-a');
  assert.throws(
    () => leases.assertCanWrite('client-b'),
    (err: unknown) => err instanceof Fault && err.code === 'project.locked',
  );
  assert.throws(
    () => leases.assertCanWrite(undefined),
    (err: unknown) => err instanceof Fault && err.code === 'project.locked',
  );

  // Heartbeat renews lease past original expiry.
  time += 3000;
  assert.equal(leases.heartbeat('client-a').ok, true);
  time += 3000;
  assert.equal(leases.snapshot().holder?.clientId, 'client-a');

  // Missing heartbeat expires lease and allows client-b to acquire.
  time += 6000;
  assert.equal(leases.snapshot().holder, null);
  const b2 = leases.acquire('client-b', 'Machine B');
  assert.equal(b2.granted, true);
  assert.equal(b2.snapshot.holder?.clientId, 'client-b');
  assert.ok(events.some((e) => e.type === 'lease.changed'));
});

test('ProjectLeaseManager supports edit request, accept handover, and reject', () => {
  let time = 1000;
  const leases = new ProjectLeaseManager({ leaseTtlMs: 5000, requestTtlMs: 10_000, now: () => time });
  const events: LeaseEvent[] = [];
  leases.subscribe((ev) => events.push(ev));

  leases.acquire('client-a', 'Host A');

  // Client B requests edit control.
  const req = leases.requestEdit('client-b', 'Viewer B');
  assert.equal(req.granted, false);
  assert.equal(req.snapshot.pendingRequest?.clientId, 'client-b');
  assert.equal(events.at(-1)?.type, 'lease.requested');

  // Reject clears pending request and notifies requester.
  const rejected = leases.respond('client-a', 'client-b', false);
  assert.equal(rejected.ok, true);
  assert.equal(rejected.snapshot.holder?.clientId, 'client-a');
  assert.equal(rejected.snapshot.pendingRequest, null);
  assert.ok(events.some((e) => e.type === 'lease.rejected' && e.targetClientId === 'client-b'));

  // Request again and accept handover.
  leases.requestEdit('client-b', 'Viewer B');
  const accepted = leases.respond('client-a', 'client-b', true);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.snapshot.holder?.clientId, 'client-b');
  assert.equal(accepted.snapshot.pendingRequest, null);

  // Previous host A is now read-only.
  assert.throws(
    () => leases.assertCanWrite('client-a'),
    (err: unknown) => err instanceof Fault && err.code === 'project.locked',
  );
  leases.assertCanWrite('client-b');

  // If holder releases while a request is pending, requester is promoted automatically.
  leases.requestEdit('client-a', 'Host A');
  const afterRelease = leases.release('client-b');
  assert.equal(afterRelease.holder?.clientId, 'client-a');
  assert.equal(afterRelease.pendingRequest, null);
});

async function apiJson<T>(
  base: string,
  pathname: string,
  clientId?: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${pathname}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(clientId ? { 'x-wg-client-id': clientId } : {}),
      ...init?.headers,
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

test('HTTP project lease enforces single-writer locks, handover, and emits SSE lease & run events', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-lease-http-'));
  const runtimes = new ProjectRuntimeManager(dataDir);
  await runtimes.init();
  const app = createAppServer(runtimes);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  try {
    const created = await apiJson<{ project: { id: string } }>(base, '/api/projects', undefined, {
      method: 'POST',
      body: JSON.stringify({ id: 'lease-demo', name: 'Lease Demo' }),
    });
    assert.equal(created.status, 201);

    // 1. Host A acquires lease.
    const acqA = await apiJson<{ granted: boolean; lease: { holder: { clientId: string; label: string } | null } }>(
      base,
      '/api/projects/lease-demo/lease/acquire',
      'host-a',
      { method: 'POST', body: JSON.stringify({ label: 'MacBook Pro' }) },
    );
    assert.equal(acqA.status, 200);
    assert.equal(acqA.body.granted, true);
    assert.equal(acqA.body.lease.holder?.clientId, 'host-a');

    // 2. Viewer B cannot acquire while Host A is active.
    const acqB = await apiJson<{ granted: boolean; lease: { holder: { clientId: string } | null } }>(
      base,
      '/api/projects/lease-demo/lease/acquire',
      'viewer-b',
      { method: 'POST', body: JSON.stringify({ label: 'Windows Desktop' }) },
    );
    assert.equal(acqB.status, 200);
    assert.equal(acqB.body.granted, false);
    assert.equal(acqB.body.lease.holder?.clientId, 'host-a');

    // 3. Viewer B is blocked (423) from saving graphs, modifying secrets, renaming, and starting runs.
    const minimalGraph = { format: 'work-graph', version: 1, nodes: [], edges: [] };
    const saveBlocked = await apiJson<{ error: string }>(base, '/api/projects/lease-demo/graph', 'viewer-b', {
      method: 'POST',
      body: JSON.stringify({ path: 'main.wg.json', document: minimalGraph }),
    });
    assert.equal(saveBlocked.status, 423);

    const secretBlocked = await apiJson<{ error: string }>(base, '/api/projects/lease-demo/secrets', 'viewer-b', {
      method: 'PUT',
      body: JSON.stringify({ key: 'TOKEN', value: '123' }),
    });
    assert.equal(secretBlocked.status, 423);

    const runBlocked = await apiJson<{ error: string }>(base, '/api/projects/lease-demo/runs', 'viewer-b', {
      method: 'POST',
      body: JSON.stringify({ mode: 'play', graph: minimalGraph }),
    });
    assert.equal(runBlocked.status, 423);

    const patchBlocked = await apiJson<{ error: string }>(base, '/api/projects/lease-demo', 'viewer-b', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    assert.equal(patchBlocked.status, 423);

    // 4. Read-only GET endpoints remain accessible to Viewer B.
    const readGraph = await apiJson<{ path: string }>(base, '/api/projects/lease-demo/graph?path=main.wg.json', 'viewer-b');
    assert.equal(readGraph.status, 200);
    const readRuns = await apiJson<{ runs: unknown[] }>(base, '/api/projects/lease-demo/runs', 'viewer-b');
    assert.equal(readRuns.status, 200);

    // 5. Connect to project SSE stream and verify lease + run.started events arrive.
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${base}/api/projects/lease-demo/events`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    const seenEvents: Array<{ event: string; data: unknown }> = [];

    const readUntil = async (predicate: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for SSE events: ${JSON.stringify(seenEvents)}`);
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        let idx = sseBuf.indexOf('\n\n');
        while (idx !== -1) {
          const chunk = sseBuf.slice(0, idx);
          sseBuf = sseBuf.slice(idx + 2);
          idx = sseBuf.indexOf('\n\n');
          if (!chunk.trim() || chunk.startsWith(':')) continue;
          let eventName = 'message';
          let dataRaw = '';
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
          }
          if (dataRaw) {
            seenEvents.push({
              event: eventName,
              data: eventName === 'message' ? dataRaw : JSON.parse(dataRaw),
            });
          }
        }
      }
    };

    try {
      await readUntil(() => seenEvents.some((e) => e.event === 'lease'));

      // Host A starts a run -> SSE should emit `event: run` with `run.started`, and `runs/:id/events?follow=1&progress=1` should stream `event: progress`.
      const startedRun = await apiJson<{ run: { id: string } }>(base, '/api/projects/lease-demo/runs', 'host-a', {
        method: 'POST',
        body: JSON.stringify({ mode: 'play', graph: minimalGraph, graphPath: 'main.wg.json' }),
      });
      assert.equal(startedRun.status, 200);
      await readUntil(() =>
        seenEvents.some(
          (e) =>
            e.event === 'run' &&
            (e.data as { type?: string; run?: { id?: string } }).type === 'run.started' &&
            (e.data as { run?: { id?: string } }).run?.id === startedRun.body.run.id,
        ),
      );

      const progRes = await fetch(
        `${base}/api/projects/lease-demo/runs/${encodeURIComponent(startedRun.body.run.id)}/events?follow=1&progress=1`,
      );
      assert.equal(progRes.status, 200);
      const progText = await progRes.text();
      assert.ok(progText.includes('event: progress'));
      assert.ok(progText.includes(startedRun.body.run.id));

      // Host A saves updated graph -> SSE should push `event: graph` carrying document, layout, and sourceClientId immediately.
      const updatedGraph = { format: 'work-graph', version: 1, nodes: [{ id: 'n1', type: 'calcNumber', position: { x: 10, y: 20 }, data: { value: 42 } }], edges: [] };
      const savedGraphRes = await apiJson<{ saved: boolean }>(base, '/api/projects/lease-demo/graph', 'host-a', {
        method: 'POST',
        body: JSON.stringify({ path: 'main.wg.json', document: updatedGraph, layout: { format: 'work-graph-layout', version: 1, positions: { n1: { x: 10, y: 20 } } } }),
      });
      assert.equal(savedGraphRes.status, 200);
      await readUntil(() =>
        seenEvents.some(
          (e) =>
            e.event === 'graph' &&
            (e.data as { type?: string; path?: string; sourceClientId?: string; document?: { nodes?: unknown[] } }).type ===
              'graph.updated' &&
            (e.data as { path?: string }).path === 'main.wg.json' &&
            (e.data as { sourceClientId?: string }).sourceClientId === 'host-a' &&
            Array.isArray((e.data as { document?: { nodes?: unknown[] } }).document?.nodes) &&
            (e.data as { document?: { nodes?: unknown[] } }).document!.nodes!.length === 1,
        ),
      );

      // Viewer B cannot clear results (423); Host A clearing keeps runs intact, marks clearedGraphs, and broadcasts `runs.cleared`.
      const clearBlocked = await apiJson<{ error: string }>(base, '/api/projects/lease-demo/runs/clear', 'viewer-b', {
        method: 'POST',
        body: JSON.stringify({ graphPath: 'main.wg.json' }),
      });
      assert.equal(clearBlocked.status, 423);

      const clearedOk = await apiJson<{ clearedGraphs: Record<string, number> }>(
        base,
        '/api/projects/lease-demo/runs/clear',
        'host-a',
        { method: 'POST', body: JSON.stringify({ graphPath: 'main.wg.json' }) },
      );
      assert.equal(clearedOk.status, 200);
      assert.ok(typeof clearedOk.body.clearedGraphs['main.wg.json'] === 'number');

      await readUntil(() =>
        seenEvents.some(
          (e) =>
            e.event === 'run' &&
            (e.data as { type?: string; graphPath?: string }).type === 'runs.cleared' &&
            (e.data as { graphPath?: string }).graphPath === 'main.wg.json',
        ),
      );

      const runsAfterClear = await apiJson<{ runs: unknown[]; clearedGraphs: Record<string, number> }>(
        base,
        '/api/projects/lease-demo/runs',
        'viewer-b',
      );
      assert.equal(runsAfterClear.status, 200);
      assert.equal(runsAfterClear.body.runs.length, 1);
      assert.ok(typeof runsAfterClear.body.clearedGraphs['main.wg.json'] === 'number');

      // Viewer B requests edit -> Host A rejects -> Viewer B requests again -> Host A accepts handover.
      const req1 = await apiJson<{ granted: boolean }>(base, '/api/projects/lease-demo/lease/request', 'viewer-b', {
        method: 'POST',
        body: JSON.stringify({ label: 'Windows Desktop' }),
      });
      assert.equal(req1.status, 200);
      assert.equal(req1.body.granted, false);

      const rej = await apiJson<{ ok: boolean }>(base, '/api/projects/lease-demo/lease/respond', 'host-a', {
        method: 'POST',
        body: JSON.stringify({ requesterId: 'viewer-b', accept: false }),
      });
      assert.equal(rej.status, 200);
      assert.equal(rej.body.ok, true);

      await apiJson(base, '/api/projects/lease-demo/lease/request', 'viewer-b', {
        method: 'POST',
        body: JSON.stringify({ label: 'Windows Desktop' }),
      });
      const acc = await apiJson<{ ok: boolean; lease: { holder: { clientId: string } | null } }>(
        base,
        '/api/projects/lease-demo/lease/respond',
        'host-a',
        { method: 'POST', body: JSON.stringify({ requesterId: 'viewer-b', accept: true }) },
      );
      assert.equal(acc.status, 200);
      assert.equal(acc.body.ok, true);
      assert.equal(acc.body.lease.holder?.clientId, 'viewer-b');

      // Now Viewer B can save, and Host A gets 423.
      const saveB = await apiJson<{ saved: boolean }>(base, '/api/projects/lease-demo/graph', 'viewer-b', {
        method: 'POST',
        body: JSON.stringify({ path: 'main.wg.json', document: minimalGraph }),
      });
      assert.equal(saveB.status, 200);
      const saveABlocked = await apiJson<{ error: string }>(base, '/api/projects/lease-demo/graph', 'host-a', {
        method: 'POST',
        body: JSON.stringify({ path: 'main.wg.json', document: minimalGraph }),
      });
      assert.equal(saveABlocked.status, 423);
    } finally {
      sseAbort.abort();
      await reader.cancel().catch(() => undefined);
    }
  } finally {
    for (const rt of runtimes.allRuntimes()) await rt.dispose();
    await new Promise<void>((resolve) => app.close(() => resolve()));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
