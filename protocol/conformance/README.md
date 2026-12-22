# Conformance cases

Each `.json` file in this folder is one case that every implementation must pass. A case is data only. The runner belongs to the engine's test suite.

Case format:

```json
{
  "name": "short-id",
  "description": "What the case checks.",
  "document": { },
  "command": { "name": "edge.connect", "payload": { } },
  "run": { "mode": "play" },
  "expect": { }
}
```

- `document`: the starting document.
- `command`: optional. It is applied to the document, and `expect` checks the result.
- `run`: optional. The graph is run, and `expect` checks the run.
- `expect` keys:
  - `ok` and `error.code`, for a command.
  - `values`: a map from a key to the full value at that key.
  - `states`: a map from a key to `{ "state": "...", "rootCause"?: { "path", "nodeId" } }`.
- Keys in `values` and `states`:
  - `nodeId` for a node at top level;
  - `nodeId:portId` for a node with several outputs, such as a block output or a load node key;
  - `blockId/innerId` for a node inside a block.
- Values are compared exactly. A matrix is an array of arrays of numbers.
- Messages are not compared. Only codes, states, values and root causes are.
