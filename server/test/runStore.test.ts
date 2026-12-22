import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { RunEvent, RunRecord } from '../../engine';
import { FileRunStore } from '../runStore';

function record(id: string, createdAt: number): RunRecord {
  return {
    id,
    mode: 'play',
    status: 'succeeded',
    graph: { nodes: [], edges: [] },
    createdAt,
    seq: 2,
  };
}

function event(runId: string, seq: number): RunEvent {
  return { runId, seq, type: seq === 2 ? 'run.finished' : 'run.state', at: seq, data: { state: 'ok' } };
}

test('FileRunStore saves, loads, lists and reads events after a sequence number', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'work-graph-run-store-'));
  try {
    const store = new FileRunStore(dir);
    await assert.equal(await store.load('missing'), undefined);
    assert.deepEqual(await store.list(), []);
    assert.deepEqual(await store.events('missing'), []);

    await store.save(record('run-b', 20));
    await store.save(record('run-a', 10));
    await store.append(event('run-a', 1));
    await store.append(event('run-a', 2));

    assert.equal((await store.load('run-a'))?.createdAt, 10);
    assert.deepEqual((await store.list()).map((r) => r.id).sort(), ['run-a', 'run-b']);
    assert.deepEqual((await store.events('run-a')).map((e) => e.seq), [1, 2]);
    assert.deepEqual((await store.events('run-a', 1)).map((e) => e.seq), [2]);

    // Saving again replaces the record without touching the append-only event log.
    await store.save({ ...record('run-a', 10), status: 'failed' });
    assert.equal((await store.load('run-a'))?.status, 'failed');
    assert.deepEqual((await store.events('run-a')).map((e) => e.seq), [1, 2]);

    await assert.rejects(store.load('../escape'), /无效的运行 id/);
    await assert.rejects(store.append(event('a/b', 1)), /无效的运行 id/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
