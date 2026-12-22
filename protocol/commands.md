# Commands

Clients change the model only through commands. A command either succeeds, or fails with a code and changes nothing.

## Transport (v0)

- `POST /api/command` with the body `{ "name": "...", "payload": { ... }, "baseRevision": 12 }`. `baseRevision` is optional.
- Success: `{ "ok": true, "revision": 13, "result": { ... } }`.
- Failure: `{ "ok": false, "error": { "code": "...", "message": "..." } }`.
- `revision` counts document changes. It goes up only when the document changes.
- If `baseRevision` is given and differs from the current revision, the command fails with `revision.conflict`. This is how two clients find out that they were editing different versions.
- Events are streamed on `GET /api/events` (see [events.md](events.md)).

This unified command envelope is the target for document commands. The local server currently exposes the project routes and the run routes listed below directly. Queries never change `revision`.

## Document commands

Every document command takes an optional `scope`: the ids of the clusters it acts in, outermost first. Without a scope it acts on the top graph. Node ids are unique across the whole document, so a node is found by its id inside the scope. An unknown scope id fails with `node.not_found`.

| Command | Payload | Result |
| --- | --- | --- |
| `doc.get` (query) | none | `{ document }` |
| `doc.replace` | `{ document }` | `{}`. The document is validated first. |
| `node.add` | `{ kind, position, data? }` | `{ id }`. The data is the kind's defaults with `data` merged over them. A cluster is not added this way; it is made by `block.group`. |
| `node.move` | `{ moves: [{ id, position }] }` | `{}`. Sent in batches at the end of a drag. Changes the layout only; the graph file is not written. |
| `node.setData` | `{ id, patch }` | `{}`. `patch` is merged into `data` shallowly. |
| `node.remove` | `{ ids }` | `{}`. Edges touching the nodes are removed too. Removing a cluster removes its inner graph. |
| `node.paste` | `{ nodes, edges, anchor? }` | `{ ids }`. Every node and edge gets a new id, including nodes inside clusters, and a cluster's port handles follow their boundary nodes. Edges that leave the pasted set are dropped. With `anchor`, the top-left corner of the pasted nodes moves there; without it they keep their positions. |
| `edge.connect` | `{ source, sourceHandle?, target, targetHandle?, replace? }` | `{ id }` |
| `edge.disconnect` | `{ ids }` | `{}` |
| `block.group` | `{ ids, label? }` | `{ id }` |
| `block.ungroup` | `{ id }` | `{}` |

For `edge.connect`, when the target port is occupied and `replace` is `true`, the existing wire into that port is removed first. Nothing else changes.

## Run commands

Runs are persistent: `server/` snapshots the graph, stores the run record and an append-only event log, and evaluates the snapshot. Editing the document afterwards does not change a run.

Implemented local HTTP routes:

| Method and path | Body / query | Result |
| --- | --- | --- |
| `POST /api/runs` | `{ graph: { nodes, edges }, mode?: "play" \| "test", paused?: boolean }` | `{ run }`. Starts a run and returns immediately with status `running`, or `paused` when `paused` is true (it then holds before its first node). |
| `GET /api/runs` | none | `{ runs }`: summaries, newest first. |
| `GET /api/runs/:id` | none | `{ run }`: status, snapshot, partial/final report, error. |
| `GET /api/runs/:id/result` | none | `{ run, running, result, error? }`: the result settled so far (final once the run has ended) and `running`, the keys of the nodes executing now. `error` is set only when a stopped run, or a failed run that settled no node, has no usable result. |
| `GET /api/runs/:id/events` | `after=<seq>` | `{ run, events }`: events with sequence number greater than `after`. |
| `GET /api/runs/:id/events?follow=1` | `after=<seq>` | Server-sent events: replay after `after`, then live events until `run.finished`. |
| `GET /api/runs/:id/checkpoints` | none | `{ checkpoints }`: checkpoints recorded for the run, oldest first. |
| `POST /api/runs/:id/pause` | none | `{ run }`. Holds before the next node. |
| `POST /api/runs/:id/resume` | none | `{ run }`. Continues a paused run. |
| `POST /api/runs/:id/step` | none | `{ run }`. Runs the next top-level node (a block with its inner nodes counts as one), then pauses again (paused runs only). |
| `POST /api/runs/:id/layer` | none | `{ run }`. Runs the nodes of the next layer, then pauses before the first node of the layer after it (paused runs only). |
| `POST /api/runs/:id/stop` | none | `{ run }`. Cancels; aborts a running exec child. |
| `POST /api/runs/:id/retry` | none | `{ run }`. Starts a new run from the finished run's snapshot with `retryOf` set. |

The legacy endpoints `POST /api/run` and `POST /api/test` remain compatibility wrappers: they start and await a run, then return the display `RunResult` (`values`, `timing`, `errors`, `failed`). They do not expose the event stream.

Target commands not implemented yet: `run.back`, node-level retry from a checkpoint, `run.value` full-value query. `run.continue` is currently `run.resume`.

Control timing:

- `pause` takes effect before the next node starts; a node already running is allowed to finish.
- `stop` aborts the control signal; `calcExec` kills its child process. A cancelled node records `run.cancelled` and the run ends `stopped`.
- `step` requires a paused run, runs one top-level node (and the inner nodes of a block) and pauses again.
- `layer` requires a paused run, runs one layer and pauses before the next. A layer is the set of nodes with the same longest path from a node with no inputs.
- When the server starts, `RunManager.recover()` marks runs left in `pending`, `running`, `paused`, or `stopping` as `stopped` with `run.interrupted`.

## Project commands

| Command | Payload | Result |
| --- | --- | --- |
| `project.open` | `{ path }` | `{ state }` |
| `project.close` | none | `{}` |
| `project.state` (query) | none | `{ path, graphs, active, interfaces }` |
| `graph.select` | `{ path }` | `{}` |
| `graph.create` | `{ name }` | `{ path }` |
| `graph.delete` | `{ path }` | `{}` |

Choosing a folder in a system dialog is the view's job. The command receives a path.

## Registry query

| Query | Result |
| --- | --- |
| `registry.get` | `{ kinds }`: each kind with its label, palette position, ports, types and data defaults. The view uses it for the palette and for instant hints. |

## Error codes

| Code | Meaning |
| --- | --- |
| `document.invalid` | The document failed validation. |
| `document.version` | Unknown `format` or `version`. |
| `node.unknown_kind` | `kind` is not in the registry. |
| `node.not_found` | The node id does not exist. |
| `port.not_found` | The handle does not exist on that node. |
| `port.type_mismatch` | The port types are not compatible. |
| `port.occupied` | The fixed input already has a wire and `replace` is not set. |
| `edge.self` | Source and target are the same node. |
| `edge.not_found` | The wire id does not exist. |
| `edge.cycle` | The edge would close a cycle. |
| `block.too_small` | Grouping needs at least two nodes. |
| `block.nested` | The selection contains a cluster or a boundary node. |
| `module.cycle` | A module reference would form a cycle. |
| `project.not_open` | No project folder is open. |
| `graph.not_found` | The path is not a graph in the project. |
| `revision.conflict` | `baseRevision` does not match the current revision. |
| `run.not_found` | No run has that id. |
| `run.exists` | A run with that id already exists. |
| `run.not_active` | The run is not executing in this process (finished or recovered). |
| `run.state` | The command is not valid in the run's current state (for example, stepping a running run). |
| `run.cancelled` | A node was aborted because the run was stopped. |
| `run.interrupted` | A run was left active by a previous process and marked stopped on recovery. |
| `connector.*` | Connector runtime failures such as `connector.unavailable`, `connector.config`, `connector.network`, `connector.http_status`, `connector.rate_limited`, `connector.bad_output`. See [connector.md](connector.md). |
| `worker.*` | Worker client failures such as `worker.invalid`, `worker.unavailable`, `worker.crashed`, `worker.bad_output`, `worker.failed`. See [worker.md](worker.md). |
| `runtime.unsupported` | A worker host does not implement the requested runtime kind. See [worker.md](worker.md). |
