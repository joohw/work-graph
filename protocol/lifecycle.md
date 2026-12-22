# Run lifecycle

A run evaluates one graph. The engine holds the run state, and clients observe it through events.

## States

| State | Meaning |
| --- | --- |
| `idle` | Not part of the current run yet. |
| `waiting` | An input has no value yet: a fixed input has no wire, or its wire comes from a node that is waiting. |
| `ready` | All inputs have values, so the node can run. A node with no inputs starts here. |
| `running` | Computing: exec code, or a block whose inner graph is running. |
| `done` | Has an output value. |
| `failed` | Its own computation raised an error. |
| `blocked` | An upstream node failed or is blocked, so it did not run. |

Transitions:

```text
idle -> waiting -> ready -> running -> done
                              |
                              v
                           failed

waiting -> blocked      (an upstream node failed or is blocked)
```

A node with any upstream input that failed or is blocked is `blocked`. Otherwise, a node with any missing or waiting input is `waiting`.

A run refuses a graph that contains a loop: `run.start` fails with `edge.cycle` and no node runs.

## Order

When several nodes are `ready`, the engine runs them by rank, then by `id`. A node's rank is the length of the longest path from a node with no inputs. The order is the same on every run, so a step sequence can be reproduced.

## Stepping (step 5)

- `run.step` runs the first `ready` node in that order, then stops. It emits the `node.state` events of that step.
- `run.continue` runs until the run finishes or `run.pause` is sent.
- `run.back` restores the state from before the last step. Values are kept as snapshots, so going back is a restore, not a re-run.

Side effects cannot be undone. A kind that has side effects declares `"effects": true`. `run.back` is refused when the step to undo ran such a node. Restarting the run is the only way back past it.

## Errors and tracing

Every `failed` or `blocked` node carries what is needed to trace the failure.

- `failed` nodes have `error: { code, message, line? }`. The codes are:
  - `compute.failed`: the kind's own computation raised an error.
  - `exec.error`: the exec code threw.
  - `exec.timeout`: the exec code exceeded `timeoutMs`.
  - `exec.no_return`: the exec code returned nothing.
  - `exec.bad_value`: the exec code returned something that is not a number, text or matrix.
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
