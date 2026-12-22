# Run lifecycle

A run evaluates one graph. A run is persisted as a record with an event log; the engine evaluates the graph snapshot, and clients observe node results through run events.

## Run states

```text
pending -> running -> paused -> running -> succeeded
                  |              |
                  |              v
                  |           stopping -> stopped
                  v
                failed
```

| Run state | Meaning |
| --- | --- |
| `pending` | Run record created; evaluation has not started. |
| `running` | Evaluation is executing nodes. |
| `paused` | The gate is holding before the next node; an already running node may still finish. |
| `stopping` | Stop was requested and the control signal is aborting work. |
| `stopped` | The run was stopped or was interrupted by a process restart (`run.interrupted`). |
| `succeeded` | All nodes settled without a failed node. |
| `failed` | A node failed or the graph could not be planned/run; `error` carries the cause. |

A run that was `pending`, `running`, `paused`, or `stopping` in a previous process is marked `stopped` with `error.code = "run.interrupted"` when the server starts (`RunManager.recover()`).

## Node result states

The engine reports these node result states today:

| State | Meaning |
| --- | --- |
| `waiting` | An input has no value: a fixed input has no wire, or its wire comes from a node that is waiting. |
| `done` | Has an output value. |
| `failed` | Its own computation raised an error. |
| `blocked` | An upstream node failed or is blocked, so it did not run. |

The target lifecycle adds explicit `ready`, `retrying`, `succeeded`, `skipped`, and `cancelled` states for worker-driven execution. The current local engine emits a node result once it settles; a live run shows partial results in its stored `report` while other nodes are still pending.

A node that is executing is not a report state. It is reported as `running`: a `node.state` event with `state: "running"` when it starts, and the `running` key list of `GET /api/runs/:id/result`. The graph view uses that list to show which node the run is on, so it follows the run rather than a replay of its timings.

A node with any upstream input that failed or is blocked is `blocked`. Otherwise, a node with any missing or waiting input is `waiting`.

A `done` or `failed` node result also carries `elapsedMs`: the real wall-clock time, in milliseconds, its computation took (see [events.md](events.md)). `start` and `end` are positions on the run timeline (a delay node's wait part of it) and are not a measured duration. A node that did not run has no `elapsedMs`; a reused result keeps the one from the run that computed it.

A run refuses a graph that contains a loop: the run ends `failed` with `edge.cycle` before any node runs.

## Order

The engine runs a graph level layer by layer. A node's layer (its rank) is the length of the longest path from a node with no inputs. No wire joins two nodes of one layer.

- The nodes of one layer run at the same time. They are started in `id` order.
- The next layer starts when every node of the current layer has settled.
- The inner graph of a block runs the same way, inside its block's node.
- Start events (`node.state` `running`) of a layer are emitted in `id` order. Result events follow the order in which nodes settle, so they can interleave between nodes of one layer.

The layers and the start order are the same on every run, so a step sequence is reproducible.

## Run control (implemented)

- `run.start` creates a persistent run from a snapshot of the graph and starts it. `POST /api/runs` returns the `running` record; `POST /api/run` and `/api/test` await completion for compatibility.
- `pause` puts the gate in the paused state. Every top-level node start checks the gate before running; a node already running is allowed to finish. `pause` can be called on a `running` or `paused` run.
- `resume` releases the gate and returns a paused run to `running`.
- `step` requires a paused run. It releases the gate for exactly one top-level node, the first in `id` order among those waiting, and the nodes inside a block run with it; then it pauses before the next top-level node. The other nodes of its layer keep waiting. If the stepped node was the last node, the run finishes `succeeded` or `failed`.
- `layer` requires a paused run. It runs every node of the next layer at the same time, then pauses before the first node of the following layer.
- A run started with `paused: true` holds before its first node, so the first `step` or `layer` runs the first node or layer.
- `stop` sets `stopping`, aborts the run signal, and kills a running `calcExec` child. A node aborted this way records `run.cancelled`; the run ends `stopped` rather than `failed`.
- `retry` creates a new run from the finished run's stored graph snapshot and sets `retryOf`. It does not mutate the old run.
- Run events (`run.state`, `node.state`, `port.state`, `run.finished`) are persisted in sequence order. See [events.md](events.md).

Not implemented yet:

- `run.back` / snapshot restore beyond the saved graph snapshot;
- resuming a recovered run from a checkpoint;
- node-level retry in place (current retry re-runs the whole snapshot);
- pausing inside a single long-running node (pause applies between nodes; stop aborts `calcExec`).

Side effects cannot be undone. A kind that has side effects will declare `"effects": true`; checkpoint/replay rules must refuse or require confirmation when replaying across effectful nodes.

## Errors and tracing

Every `failed` or `blocked` node carries what is needed to trace the failure.

- `failed` nodes have `error: { code, message, line? }`. The codes are:
  - `compute.failed`: the kind's own computation raised an error.
  - `exec.error`: the exec code threw.
  - `exec.timeout`: the exec code exceeded `timeoutMs`.
  - `exec.no_return`: the exec code returned nothing.
  - `exec.bad_value`: the exec code returned something that is not a number, text or matrix.
  - `run.cancelled`: the node was aborted because the run was stopped.
  - `load.unreadable`, `load.missing`: a weight file or matrix key cannot be read.
  - `node.unknown_kind`, `port.not_found`, `port.occupied`, `port.type_mismatch`: the document does not describe a valid wire. These are checked again when the run starts, so an edited file cannot run an invalid wire.
  - `module.missing`, `module.cycle`, `module.depth`, `module.unreadable`: a block cannot load its graph.
  - `test.*`: see [Test runs](#test-runs).
  - `line` is the line in the user's code, not in the wrapper the engine adds.
- `blocked` nodes have `rootCause` and `blockedBy`, both of the form `{ path, nodeId }`.
  - `rootCause` is the failed node where the chain began.
  - `blockedBy` is the immediate upstream node that is failed or blocked.
  - Following `blockedBy` from any blocked node reaches `rootCause`.
- Errors inside a block are reported on the inner node, with `path` set to its block chain. The block itself becomes `failed`, and its `rootCause` is that same inner node.
- A failed node also records `inputs`: a summary of each input value it received. Users can see what went in.

## Exec nodes

- `calcExec` runs its code in a child JavaScript process. The engine waits for the result. It does not wait for the process to exit.
- The result must be a number, text or matrix.
- `timeoutMs` is in `data`. The default is 10000 ms, to be confirmed. On timeout the child is killed and the node fails with `exec.timeout`.
- A crash in the child fails only that node.

## Delay nodes

A `calcDelay` node passes its input value on unchanged. On the run timeline it starts when its input is ready and ends `ms` later. The engine does not wait; a view reveals the delay over time.

## Blocks

A block runs once all its inputs have values. Its inner graph gets the input values at its boundary input nodes. Each output port of the block gets its value when the matching inner boundary node is `done`. Inner nodes report with their `path`. If an inner node fails, the block fails, but output ports whose inner boundary node is `done` keep their values.

## Test runs

`run.start` with `mode: "test"` binds each test input to the `boundaryIn` port it names. A test run needs exactly one test input for each boundary input of the graph, and each test input must name one of them. When a binding is wrong, nothing runs, and each problem is reported on its node:

- `test.unbound`: the test input names no port. On the test input.
- `test.port_missing`: the port it names does not exist. On the test input.
- `test.duplicate`: another test input already feeds that port. On the test input.
- `test.type_mismatch`: the port does not accept a number. On the test input.
- `test.missing_input`: no test input feeds this boundary input. On the boundary input.

A play run of a module ignores test inputs, so its boundary inputs are `waiting`. A play run of the project's main graph never uses test inputs.
