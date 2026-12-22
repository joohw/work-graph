# Events

## Run events (implemented)

Runs persist an append-only event log. Events are available on:

- `GET /api/runs/:id/events?after=<seq>` -> `{ run, events }` for polling or reconnect replay.
- `GET /api/runs/:id/events?after=<seq>&follow=1` -> server-sent events: existing events after `seq` are replayed, then live events are delivered until `run.finished`. Each message carries `id: <seq>`, so a reconnecting `EventSource` sends `Last-Event-ID` and resumes after the last event it received. The stream also ends when the run is no longer active, even if its `run.finished` could not be written to the log.

Each event has:

```json
{
  "seq": 4,
  "runId": "run-...",
  "type": "node.state",
  "at": 1760000000000,
  "data": {}
}
```

| Event | Data | When |
| --- | --- | --- |
| `run.state` | `{ state }` | A run changes status: `pending`, `running`, `paused`, `stopping`, `stopped`, `succeeded`, `failed`. |
| `checkpoint.saved` | `{ checkpointId, label?, nodeId?, path?, states, data? }` | The engine persisted a checkpoint for the active run. |
| `node.state` | `{ key, nodeId, path, state, value?, error?, rootCause?, blockedBy?, elapsedMs? }` | A node result is recorded in the partial report. |
| `port.state` | `{ key, nodeId, path, state, value?, error?, rootCause?, blockedBy? }` | A port result is recorded (load keys, block outputs). `key` is `<nodeKey>:<portKey>`. |
| `run.finished` | `{ ok, status, error? }` | The run reached a terminal status. Last event of a run. |

Rules:

- `seq` starts at 1 and increases by one for every event of that run. `(runId, seq)` is the idempotency key for clients.
- `path` is the list of block ids from the top graph down to the node; `[]` at top level. `key` is the path-qualified node key used in run reports, for example `c1/f` or `c1/f:port`.
- `value` is a display summary: numbers and text are sent as-is; a matrix is sent as its shape, for example `"2×3"`. Full values remain in the stored run report.
- Events are persisted before they are emitted. A client can reload the current run with `GET /api/runs/:id` and ask for events after its last seen `seq`.
- Events are appended as they happen; the whole run record (graph and report) is saved only at state changes. The log is therefore the source of `seq`: a stored record can trail it after a crash.
- A run that is stopped or interrupted still emits `run.state` and `run.finished`.
- A node emits `node.state` with `state: "running"` and data `{ key, nodeId, path, state }` when it starts executing, after the gate lets it run. This is not a report result: the node's settled `node.state` replaces it in the report. A node is running from its start event until its result is recorded or its evaluation ends.
- `node.state` / `port.state` are emitted as each result settles. A paused run can be inspected from its stored partial report even while a node is running.
- `elapsedMs` is the measured wall-clock time, in milliseconds, that the node's own computation took, taken with a monotonic clock around the call (inside a block, around its inner graph). It is present only on results of nodes that actually ran (`done` or `failed`), and it is not `end - start`: the latter is a position on the run timeline and includes the logical wait of a delay node. A result reused by an incremental run keeps the `elapsedMs` of the computation that produced it.
- `checkpoint.saved` reports state references, not a copy of state. State operations and checkpoint rules are in [state.md](state.md).

## Project events (implemented)

`GET /api/project/events` is a server-sent event stream. Its `data` is the changed graph path; the client refreshes the project state/interfaces as needed. This is separate from run events.

## Document events (target)

The unified document command stream (`doc.changed`, `project.changed`, `registry.changed`) on `GET /api/events` is planned with the command transport. In v0, document and project state are fetched through the project routes.
