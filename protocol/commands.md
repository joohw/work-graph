# Commands

Clients change the model only through commands. A command either succeeds, or fails with a code and changes nothing.

## Transport (v0)

- `POST /api/command` with the body `{ "name": "...", "payload": { ... }, "baseRevision": 12 }`. `baseRevision` is optional.
- Success: `{ "ok": true, "revision": 13, "result": { ... } }`.
- Failure: `{ "ok": false, "error": { "code": "...", "message": "..." } }`.
- `revision` counts document changes. It goes up only when the document changes.
- If `baseRevision` is given and differs from the current revision, the command fails with `revision.conflict`. This is how two clients find out that they were editing different versions.
- Events are streamed on `GET /api/events` (see [events.md](events.md)).

Queries use the same endpoint. They never change `revision`.

## Document commands

Every document command takes an optional `scope`: the ids of the clusters it acts in, outermost first. Without a scope it acts on the top graph. Node ids are unique across the whole document, so a node is found by its id inside the scope. An unknown scope id fails with `node.not_found`.

| Command | Payload | Result |
| --- | --- | --- |
| `doc.get` (query) | none | `{ document }` |
| `doc.replace` | `{ document }` | `{}`. The document is validated first. |
| `node.add` | `{ kind, position, data? }` | `{ id }`. The data is the kind's defaults with `data` merged over them. A cluster is not added this way; it is made by `block.group`. |
| `node.move` | `{ moves: [{ id, position }] }` | `{}`. Sent in batches at the end of a drag. |
| `node.setData` | `{ id, patch }` | `{}`. `patch` is merged into `data` shallowly. |
| `node.remove` | `{ ids }` | `{}`. Edges touching the nodes are removed too. Removing a cluster removes its inner graph. |
| `node.paste` | `{ nodes, edges, anchor? }` | `{ ids }`. Every node and edge gets a new id, including nodes inside clusters, and a cluster's port handles follow their boundary nodes. Edges that leave the pasted set are dropped. With `anchor`, the top-left corner of the pasted nodes moves there; without it they keep their positions. |
| `edge.connect` | `{ source, sourceHandle?, target, targetHandle?, replace? }` | `{ id }` |
| `edge.disconnect` | `{ ids }` | `{}` |
| `block.group` | `{ ids, label? }` | `{ id }` |
| `block.ungroup` | `{ id }` | `{}` |

For `edge.connect`, when the target port is occupied and `replace` is `true`, the existing wire into that port is removed first. Nothing else changes.

## Run commands

| Command | Payload | Result |
| --- | --- | --- |
| `run.start` | `{ mode: "play" \| "test" }` | `{ runId }` |
| `run.stop` | `{ runId }` | `{}` |
| `run.value` (query) | `{ runId, nodeId, port? }` | `{ value }`. The full value, not a display summary. |

Step commands (`run.step`, `run.continue`, `run.pause`, `run.back`) belong to step 5 and are specified in [lifecycle.md](lifecycle.md).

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
