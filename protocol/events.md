# Events

The engine sends events on `GET /api/events` as server-sent events. Each event has a `type` and a JSON `data`. Events are not replayed. A client that reconnects calls `doc.get` and `project.state` to catch up.

| Event | Data | When |
| --- | --- | --- |
| `doc.changed` | `{ revision, document }` | after every command that changes the document |
| `project.changed` | `{ state }` | a project was opened or closed, a graph was selected, or a graph file changed on disk |
| `registry.changed` | `{ kinds }` | plugins were loaded or unloaded (later) |
| `run.started` | `{ runId, mode }` | a run begins |
| `node.state` | `{ runId, seq, nodeId, path, state, value?, error?, rootCause? }` | a node changed state (see [lifecycle.md](lifecycle.md)) |
| `run.finished` | `{ runId, ok }` | the run completed, failed, or was stopped |
| `error` | `{ code, message }` | an asynchronous failure that no command is waiting for |

Rules:

- Within a run, `seq` goes up by one for every `node.state` event.
- `path` is the list of block ids from the top graph down to the node. It is `[]` at top level.
- `value` in `node.state` is a summary for display. A matrix is sent as its shape, for example `"2×3"`. The full value comes from `run.value`.
- A view applies `doc.changed` by replacing its copy with the snapshot. In v0 every event carries the whole document. Patches can come later if documents grow.
