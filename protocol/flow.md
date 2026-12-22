# Flow

Flow propagation is separate from the graph document. The document records topology; runtime values move as `Flow` envelopes through channels.

## Modes

- `value`: one value ready at a point in time. Current engine execution uses this model.
- `batch`: a bounded list of flows handled together. Local batch channels and envelopes are implemented.
- `stream`: a long-running logical channel. The envelope/channel primitives exist; streaming execution, credits, and checkpoint-bound acks are target work.

A node kind declares or implies its mode. The document does not store runtime flow payloads.

## Envelope

```ts
interface Flow<T> {
  value: T | ArtifactRef;
  meta: {
    traceId: string;
    eventId?: string;
    ts?: number;
    partitionKey?: string;
    schemaVersion?: number;
  };
}
```

Rules:

- `meta.traceId` is required and non-empty.
- `meta.ts`, when present, is a finite number; `meta.schemaVersion` is a non-negative integer.
- `value` must not be `undefined`, a function, or a symbol.
- Invalid envelopes fail with `flow.invalid`.

Helper: `flowOf(value, meta)` validates and returns a flow with a copied meta object.

## Artifact references

Large values travel by reference:

```json
{
  "kind": "artifact",
  "ref": "artifact://local/art-ab12cd34",
  "type": "matrix",
  "mediaType": "application/json",
  "bytes": 1057100,
  "summary": "784×128"
}
```

- `kind` is always `"artifact"`, `ref` is non-empty.
- Optional `type`, `mediaType`, and `summary` are strings; `bytes` is a non-negative finite number.
- `artifactRef(ref, extra)` validates and builds a reference.
- `MemoryArtifactStore` is the local reference implementation: `put(bytes | string, extra)` returns a ref, `get(ref | string)` returns a copy of bytes or `undefined`, and `delete(ref | string)` removes it. A file/object store can implement the same shape later.
- Full values remain in artifacts/state stores; run events carry summaries and references, not bytes.

## Channel

`FlowChannel<T>` is a bounded, single-consumer FIFO channel for local batch/stream execution:

```ts
new FlowChannel<T>({
  capacity: 64,             // positive integer, default 64
  overflow: 'block',        // 'block' | 'drop' | 'fail'
  now: () => Date.now(),
  onChange: (stats) => {},  // optional metrics hook; a throwing hook does not break the channel
});
```

Methods:

| Method | Behaviour |
| --- | --- |
| `push(flow)` | Async. `block`: waits for space; `drop`: returns `false` without enqueueing when full; `fail`: throws `flow.full`. Returns `true` when accepted. Closed channel throws `flow.closed`. |
| `tryPush(flow)` | Synchronous, never waits. Enqueues if space; `drop` returns `false` when full; otherwise throws `flow.full`. |
| `pull()` | Async. Waits for the next flow, or resolves `undefined` when closed and empty. |
| `drain()` | Removes and returns all currently buffered flows. |
| `close()` | Idempotent. Rejects new pushes, wakes waiting pulls; buffered flows remain pullable/drainable. |
| `stats()` | Returns a `ChannelStats` snapshot. |

`ChannelStats`:

```ts
interface ChannelStats {
  capacity: number;
  size: number;
  peakSize: number;
  enqueued: number;
  dequeued: number;
  dropped: number;
  waitingToPush: number;
  closed: boolean;
  lastEventId?: string;
  lastTimestamp?: number;
  updatedAt: number;
}
```

Semantics implemented by the local channel:

- FIFO ordering of envelopes; `peakSize <= capacity`.
- `block` backpressure: a waiting `push` stays pending until a `pull`/`drain` frees space (or the channel closes).
- `drop` drops the incoming flow when full and increments `dropped`; it does not evict existing flows.
- `fail` throws `flow.full` and enqueues nothing.
- `lastEventId` is the `meta.eventId` of the last accepted flow; `lastTimestamp` is its `meta.ts` or arrival time.
- `onChange` fires on state changes, including when a push begins waiting (`waitingToPush`).

Error codes: `flow.invalid`, `flow.full`, `flow.closed`.

## Not implemented yet

- Wiring `FlowChannel` into graph execution and node kinds.
- Credits/acks, watermark/event-time windows, partition ordering, and dead-letter handling for continuous streaming.
- Persisted stream channels and checkpoint-bound consumer offsets (StateStore and checkpoints provide the building blocks).
- File/object artifact stores.
