import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followRun } from './follow';

// An EventSource the test drives by hand.
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }
}

// A request for a run result, answered or failed by the test.
interface PendingRequest {
  answer(body: unknown): void;
  fail(err: unknown): void;
}

function progress(status: string) {
  return {
    run: { id: 'run-1', mode: 'play', status },
    running: [],
    result: { values: {}, timing: {}, errors: {}, failed: [] },
  };
}

const realFetch = globalThis.fetch;
const realEventSource = globalThis.EventSource;
let requests: PendingRequest[] = [];

function setup() {
  FakeEventSource.instances = [];
  requests = [];
  globalThis.fetch = (() =>
    new Promise((resolve, reject) => {
      requests.push({
        answer: (body) => resolve({ ok: true, status: 200, json: async () => body } as Response),
        fail: reject,
      });
    })) as typeof fetch;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
}

function restore() {
  globalThis.fetch = realFetch;
  globalThis.EventSource = realEventSource;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('each event asks for the result, and events during a request ask once more', async () => {
  setup();
  try {
    const seen: string[] = [];
    const follow = followRun('run-1', (next) => seen.push(next.run.status));
    const source = FakeEventSource.instances[0];
    assert.equal(requests.length, 1);
    source.onmessage?.();
    source.onmessage?.();
    assert.equal(requests.length, 1);

    requests[0].answer(progress('running'));
    await flush();
    assert.deepEqual(seen, ['running']);
    assert.equal(requests.length, 2);

    requests[1].answer(progress('succeeded'));
    const final = await follow.done;
    assert.equal(final?.run.status, 'succeeded');
    assert.equal(source.closed, true);
    assert.equal(requests.length, 2);
  } finally {
    restore();
  }
});

test('a stream error asks for the result, and a finished run closes the stream', async () => {
  setup();
  try {
    const follow = followRun('run-1', () => {});
    const source = FakeEventSource.instances[0];
    requests[0].answer(progress('running'));
    await flush();
    source.onerror?.();
    assert.equal(requests.length, 2);
    requests[1].answer(progress('failed'));
    assert.equal((await follow.done)?.run.status, 'failed');
    assert.equal(source.closed, true);
  } finally {
    restore();
  }
});

test('closing the follow resolves without a result and stops asking', async () => {
  setup();
  try {
    const follow = followRun('run-1', () => {});
    const source = FakeEventSource.instances[0];
    follow.close();
    assert.equal(await follow.done, undefined);
    assert.equal(source.closed, true);
    source.onmessage?.();
    requests[0].answer(progress('running'));
    await flush();
    assert.equal(requests.length, 1);
  } finally {
    restore();
  }
});

test('a request that cannot reach the backend rejects the follow and closes the stream', async () => {
  setup();
  try {
    const follow = followRun('run-1', () => {});
    const source = FakeEventSource.instances[0];
    requests[0].fail(new TypeError('fetch failed'));
    await assert.rejects(follow.done);
    assert.equal(source.closed, true);
  } finally {
    restore();
  }
});

test('direct SSE progress events update state with zero GET /result round-trips', async () => {
  setup();
  const listeners: Record<string, Array<(ev: { data: string }) => void>> = {};
  class PushEventSource extends FakeEventSource {
    addEventListener(type: string, cb: (ev: { data: string }) => void) {
      (listeners[type] ??= []).push(cb);
    }
  }
  globalThis.EventSource = PushEventSource as unknown as typeof EventSource;
  try {
    const seen: string[] = [];
    const follow = followRun('run-1', (next) => seen.push(next.run.status));
    const source = FakeEventSource.instances[0];
    assert.equal(requests.length, 0);

    for (const cb of listeners.progress ?? []) cb({ data: JSON.stringify(progress('running')) });
    for (const cb of listeners.progress ?? []) cb({ data: JSON.stringify(progress('succeeded')) });

    const final = await follow.done;
    assert.equal(final?.run.status, 'succeeded');
    assert.deepEqual(seen, ['running', 'succeeded']);
    assert.equal(requests.length, 0);
    assert.equal(source.closed, true);
  } finally {
    restore();
  }
});
