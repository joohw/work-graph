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
- Executing the data flow. The app visualizes and edits graphs; it does not run them.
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

The saved file format:

```json
{
  "version": 1,
  "nodes": [],
  "edges": []
}
```

Only `version`, `nodes`, and `edges` are persisted. Selection, measured sizes, and viewport state are not saved in v1.

## Architecture

```text
index.html -> src/main.tsx -> src/App.tsx
                                 |
                                 +-- React Flow canvas (nodes, edges, controls, minimap)
                                 +-- graph state (useState + applyNodeChanges / applyEdgeChanges)
```

- `App.tsx` owns graph state and passes change handlers to React Flow.
- Graph logic should move to `src/graph/` as it grows: document types, validation, and import/export.
- Node renderers should live in `src/nodes/` once there is more than one custom node type.

## Interaction Model

- Drag a node to move it.
- Drag from a node handle to another node to create an edge.
- Select a node or edge and press Delete to remove it.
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

## Open Questions

- Should edges carry labels that describe the data being passed?
- Should the document format be versioned from v1, or only after the first external user?
- Should auto-layout be a one-shot action or a persistent mode?

## Recommended First Milestone

1. Scaffold the app and render a static graph.
2. Support move, connect, and delete.
3. Add JSON export so a graph can be saved and reloaded.
