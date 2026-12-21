# work-graph Design

## Status

Draft for implementation.

## Purpose

work-graph lets a user see how data moves through a system as a graph of nodes and edges, and edit that graph directly in the browser. The first version is a local, single-user canvas. It is not a multi-tenant service.

```text
source node -> processing node -> destination node
                     |
                     v
                 sink node
```

## Goals

- Render a directed data flow graph with React Flow.
- Let users add, move, connect, and delete nodes and edges.
- Keep the graph as plain JSON so it can be exported, imported, and version-controlled.
- Make edge direction and data flow obvious without extra explanation.
- Keep the first version small and easy to review.

## Non-Goals

- Multi-user collaboration or cloud sync.
- Cloud execution or multi-tenant runs. Graphs run on the user's own machine through a local backend. Code nodes are trusted local programs and are not sandboxed.
- A plugin system in the first version.
- Auto-layout in the first version (planned later with dagre or elkjs).

## Core Concepts

### Node

A node is a step, component, or endpoint in the data flow.

```json
{
  "id": "gateway",
  "type": "default",
  "position": { "x": 220, "y": 80 },
  "data": { "label": "Gateway" }
}
```

Notes:

- `id` is stable and unique. Labels may change; ids must not.
- `position` is canvas coordinates, not screen pixels.
- `data` holds app-specific fields. Keep it JSON-serializable.

### Edge

An edge is a directed flow from `source` to `target`.

```json
{
  "id": "e-gateway-router",
  "source": "gateway",
  "target": "router",
  "animated": true
}
```

Notes:

- Direction is always source to target.
- `animated` shows flow direction at a glance. It is the default for flow edges.

### Graph Document

The saved document (a `.wg.json` file, and the autosave in localStorage) has this shape:

```json
{
  "format": "work-graph",
  "version": 1,
  "nodes": [],
  "edges": []
}
```

Rules:

- Persisted per node: `id`, `type`, `position`, `data`, `hidden`, `sourcePosition`, and `targetPosition`, each when set.
- Persisted per edge: `id`, `source`, `target`, `sourceHandle`, `targetHandle`, `animated`, and `data` (cluster boundary information), each when set.
- Not persisted in the document: selection, measured sizes, drag state, computed values, and running state. Values are recomputed on every run.
- The viewport (pan and zoom) is saved in localStorage under its own key, updated on every move. It is kept out of the document so exported files do not depend on the view.
- `data` holds node settings only, for example a number's `value`, a code node's `code`, or an agent's `prompt`. Every field has a default in code, so a missing field is not an error.
- Old data does not need to be migrated (see AGENTS.md). A changed format bumps `version`, and documents with any other version are refused with a message.
- Unknown node types are kept on load, written back unchanged, and drawn as a placeholder. An older app must not delete nodes it does not understand.
- Credentials are never stored in the document. GitHub and LLM access come from the local CLI logins or environment variables.
- Storage: localStorage keeps the autosave of the current document. Import and export use `.wg.json` files. Editing and saving work offline. Running needs the local backend.

## Architecture

```text
Browser (React Flow editor)                    Local backend (Node, server/)
index.html -> src/main.tsx -> src/App.tsx
                                 |  POST /api/run (graph JSON)
                                 +----------------------------->  evaluate in dependency order
                                 <-----------------------------    values per node
                                 +-- localStorage autosave, .wg.json import/export
```

- `App.tsx` owns graph state and the display timeline (delays, running states). Once the backend exists, it does not compute node values itself.
- Graph logic lives in `src/graph/`: document types, format checks, and import/export.
- Evaluation lives only in the backend (`server/evaluate.ts`). The browser keeps node constants, editing helpers, and the display timeline in `src/calc/`.
- Node renderers live in `src/calc/` for now and should move to `src/nodes/` once there are more custom node types.

## Calculation and Execution

A run is explicit: the user presses 播放. The browser sends the document to the backend, the backend evaluates it in dependency order and returns one value per node, and the browser reveals the values on its timeline.

API (first version):

- `POST /api/run` with a graph document as the body, returning `{ "values": { "<nodeId>": value } }`.
- If progress is needed later, the same run can stream per-node results with server-sent events.

Node kinds:

| type | Node | Data | Runs in |
| --- | --- | --- | --- |
| `calcNumber` | Number | `value`, `initial` | backend, pure |
| `calcAdd` | Add | none | backend, pure |
| `calcFormat` | Format | `precision`, `grouping` | backend, pure |
| `calcDelay` | Delay | `ms` | backend value, browser timeline |
| `calcExec` | Execute | `code` | backend, local JavaScript function |
| `githubRepo` (planned) | GitHub repo | `repo` (`owner/name`) | backend, `gh api` |
| `agent` (planned) | Agent | `prompt`, `agent` (`codex`, `claude`, `opencode`) | backend, local CLI |

Execute node:

- The code is the body of a function. `inputs` holds the connected values in edge order, and `return` sets the output.
- It runs as a local program in the backend process, with no sandbox.
- An exception becomes the output text, so one failing node does not stop the run.

Agent node:

- The prompt may use `{input}` for the first connected value and `{inputs[n]}` for the others.
- The backend runs the selected CLI non-interactively and uses stdout as the output: `codex exec` for codex, `claude -p` for Claude Code, and `opencode run` for opencode. The exact flags are confirmed when the node is implemented.
- The CLI must be installed and logged in on the same machine.

GitHub repo node:

- The backend calls `gh api` with the local `gh` login. The output is the repository JSON, or a selected field.

Agent and GitHub nodes have a timeout set in code. The execute node has no timeout by default (see Open Questions).

## Interaction Model

- Drag a node to move it.
- Drag from a node handle to another node to create an edge.
- Select a node or edge and press Delete to remove it.
- Ctrl+C copies the selected nodes and the edges between them. Ctrl+V pastes them at the mouse position, selected, with new ids. The clipboard lives in memory for the current window; clusters are not copied.
- Mouse wheel or pinch zooms; drag on the empty canvas pans.
- Controls provide zoom in/out and fit view. The minimap shows the whole graph.

## Implementation Phases

### Phase 1: Foundation

- Scaffold with Vite, React, and TypeScript.
- Render a static graph with React Flow.
- Support move, connect, and delete through controlled state.

### Phase 2: Document Model

- Add `src/graph/` with typed `GraphDocument`, `GraphNode`, and `GraphEdge`.
- Add validation: unique ids, edges that reference existing nodes.
- Add JSON import and export.

### Phase 3: Editing

- Add a node palette to create nodes.
- Add inline label editing.
- Add undo and redo.

### Phase 4: Layout and Custom Nodes

- Add auto-layout with dagre or elkjs.
- Add custom node types (source, processor, sink) with distinct styles.

### Phase 5: Offline Document Format

- Add `format` and `version` to the document, and refuse documents with any other version.
- Add `.wg.json` import and export. Keep the localStorage autosave.

### Phase 6: Backend Execution

- Add `server/` (Node, TypeScript) with `POST /api/run`.
- Move evaluation from the browser to `server/evaluate.ts`, which returns values and timing per node.
- Evaluate in the backend. Keep the display timeline and running states in the browser.
- Run execute nodes in the backend.

### Phase 7: GitHub Repo Node

- Add `githubRepo` with a `gh api` call and a timeout.

### Phase 8: Agent Node

- Add `agent` for the codex, claude code, and opencode CLIs.
- Support `{input}` and `{inputs[n]}` placeholders in prompts.

## Open Questions

- Should the execute node have a default timeout, or none, since it is a local program?
- Which working directory should an agent node use: the graph's own folder, a per-node setting, or the server's current directory?
- Should run results stream per node (server-sent events), or come back in one response?
- Should edges carry labels that describe the data being passed?
- Should auto-layout be a one-shot action or a persistent mode?

## Recommended First Milestone

1. Scaffold the app and render a static graph.
2. Support move, connect, and delete.
3. Add JSON export so a graph can be saved and reloaded.
