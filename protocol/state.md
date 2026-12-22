# State

State is durable data owned by the engine/StateStore, not by nodes, workers, or the graph document. A graph document stores configuration; offsets, cursors, counters, dedupe keys, and checkpoints live in state.

## Scopes and namespaces

| Scope | Namespace | Use |
| --- | --- | --- |
| `run` | Run id | Data private to one run/attempt, removed with the run's retention policy. |
| `graph` | Graph identity (for example project path or graph id) | Data shared across runs of a graph, such as counters or last processed markers. |
| `node` | Node/connector identity (for example `graphId/nodeId`) | Data owned by one node or connector instance, such as an offset or cursor. |

A namespace is a non-empty string without NUL. Each namespace has:

- a monotonic `revision` that increments on every non-empty commit;
- a map of keys to `StateEntry { value, version, updatedAt }`.

A key's `version` starts at 1 and increments on every change; a missing key has version 0. Values must be valid JSON values: strings, finite numbers, booleans, `null`, arrays, or plain objects. `undefined`, `NaN`, `Infinity`, functions, class instances, and `Date` are refused with `state.invalid`.

## Leases

A lease grants read/commit access to one scope/namespace and an optional key allowlist:

```json
{
  "id": "lease-ab12cd34",
  "scope": "graph",
  "namespace": "orders",
  "keys": ["cursor", "dedupe"],
  "expiresAt": 1760000060000,
  "owner": "connector-worker-1"
}
```

- `keys` absent/null grants all keys in the namespace; an array limits access to those keys.
- `ttlMs` defaults to 60 seconds. `renew` extends the expiry.
- Expired or revoked leases fail with `state.lease_expired` / `state.lease_invalid`.
- Access to a key outside the allowlist fails with `state.lease_scope`.
- Leases are in-memory and are not persisted across a StateStore restart.
- A worker receives a lease id, never unrestricted store access.

## Operations

`StateOp` is one of:

```json
{ "op": "set", "key": "cursor", "value": "991823" }
{ "op": "set", "key": "cursor", "value": "991824", "ifVersion": 1 }
{ "op": "delete", "key": "cursor", "ifVersion": 2 }
{ "op": "compareAndSet", "key": "cursor", "expect": "991823", "value": "991824" }
```

A commit applies all operations atomically:

1. Validate the lease and every key/op/value.
2. Apply operations in order to a working copy.
3. `set`/`delete` with `ifVersion` compare against the current key version (or 0 when missing).
4. `compareAndSet` compares the current value with `expect` (use `undefined`/omitted expect only for a missing key).
5. If any check fails, nothing is committed and the commit fails with `state.conflict`.
6. On success, increment the namespace revision, bump changed key versions, persist, then publish.

A persistence failure also rolls back the in-memory commit and propagates the error.

```ts
interface StateStore {
  lease(request: StateLeaseRequest): Promise<StateLease>;
  renew(leaseId: string, ttlMs?: number): Promise<StateLease>;
  revoke(leaseId: string): Promise<void>;
  read(leaseId: string, keys?: readonly string[]): Promise<Record<string, StateEntry | undefined>>;
  commit(leaseId: string, ops: readonly StateOp[]): Promise<{ revision: number }>;
  snapshot(scope: StateScope, namespace: string): Promise<StateSnapshot>;
  revision(scope: StateScope, namespace: string): Promise<number>;
}
```

`LocalStateStore` is the in-process reference implementation. It supports an optional `persist(dump)` callback and an initial dump. `server/stateStore.ts` wraps it with atomic file writes (`FileStateStore`).

## Checkpoints

A checkpoint does not copy state. It stores state references at revisions:

```json
{
  "id": "cp-ab12cd34",
  "runId": "run-ab12cd34",
  "createdAt": 1760000000000,
  "label": "after parse",
  "nodeId": "parse",
  "path": [],
  "states": [{ "scope": "graph", "namespace": "orders", "revision": 3 }],
  "data": { "rows": 10 }
}
```

- Engine method: `RunManager.addCheckpoint(runId, input)` while the run is `running` or `paused`.
- Persisted in the RunStore (`saveCheckpoint` / `listCheckpoints`, `GET /api/runs/:id/checkpoints`).
- Emits a `checkpoint.saved` run event with the checkpoint id, node/path, states, and data.
- Restoring state from a checkpoint is not implemented yet; the state store keeps revisions and retention/TTL policy.
- Side-effectful steps still require explicit confirmation before replay; checkpoints do not undo external effects.

## Error codes

| Code | Meaning |
| --- | --- |
| `state.invalid` | Invalid scope, namespace, key, lease request, operation, or value. |
| `state.lease_invalid` | Lease id is unknown or revoked. |
| `state.lease_expired` | Lease has expired. |
| `state.lease_scope` | Key is outside the lease allowlist. |
| `state.conflict` | `ifVersion` or `compareAndSet` expected value did not match. |
