# Model

## Document

A graph is one JSON document, saved as a `.wg.json` file:

```json
{
  "format": "work-graph",
  "version": 1,
  "nodes": [],
  "edges": []
}
```

### Node

```json
{ "id": "num-k3j9a2", "type": "calcNumber", "data": { "value": 2, "initial": 2 } }
```

- `id`: unique across the whole document, including nodes inside blocks. Stable. The engine generates it as a kind prefix and a random string. Never a timestamp.
- `type`: the node kind (see [Kinds](#kinds)). A node whose kind is unknown is kept on load and written back unchanged. It fails on run with `node.unknown_kind`.
- `data`: a JSON object with the kind's settings. Each field has a default in the kind's definition, so a missing field is not an error.

These fields are view state and are not stored: `hidden`, `position`, `sourcePosition`, `targetPosition`, `selected`, measured sizes, drag state. The position is kept in the [layout](#layout).

### Edge

```json
{ "id": "e-k3j9a2-q7w2e1", "source": "num-k3j9a2", "target": "add-q7w2e1", "targetHandle": "in-0" }
```

- `source`, `target`: node ids.
- `sourceHandle`, `targetHandle`: port ids. Omit them, or set them to `null`, when the kind has only one port on that side.
- An edge carries no data. Block boundaries are described by nodes, not by edges.

### Canonical form

The engine writes every document in one canonical form, so that files diff cleanly in git:

- nodes sorted by `id`, edges sorted by `id`;
- keys in the order shown above;
- two-space indentation, LF line endings, a final newline.

The same graph always produces the same bytes.

### Layout

Where nodes sit on the canvas is kept in a layout file beside the graph: `main.wg.json` has `main.layout.json`. Moving or arranging nodes changes only the layout file, so the graph file, its diffs, and its run results are unaffected.

```json
{
  "format": "work-graph-layout",
  "version": 1,
  "positions": {
    "num-k3j9a2": { "x": 120, "y": 80 }
  }
}
```

- `positions`: keyed by node id, at every level, nodes inside blocks included.
- Coordinates are integers. Entries are sorted by id, in the same canonical form as the graph.
- A node with no entry is placed by the editor in a grid beside the placed nodes of its level. A graph file from an older version may still carry `position` on a node: it is used when the layout has no entry for that node, and is not written back into the graph file.
- A layout of another format or version is refused, as a document is.

## Types

Port types:

| Type | Value |
| --- | --- |
| `number` | a finite number |
| `matrix` | a rectangular array of arrays of numbers |
| `text` | a string |
| `any` | any value. Checked when the node runs, not when wires are connected. |

An edge from an output of type `A` to an input of type `B` is allowed when `A` equals `B`, or when either side is `any`.

There is no implicit iteration, broadcasting or merging. A node receives the whole value on each of its wires. This is intentional: graphs are scripts, not lists of lists.

## Ports and kinds

A kind declares:

- `label`: its name in the palette.
- `inputs`: fixed input ports, in order. Each port has an `id`, a `name` and a `type`.
- `variadic` (optional): one input port group with a `type`. Each wire into it is one positional argument.
- `outputs`: output ports. The only output port of a kind is named `out`.
- `data`: default settings.

Connection rules:

1. A fixed input port accepts at most one wire. A second wire into an occupied fixed port is rejected, unless the command sets `replace: true`.
2. A variadic port accepts any number of wires. Arguments are ordered by port number (`in-0`, `in-1`, ...). Gaps in the numbering are allowed.
3. An edge must join an existing output port to an existing input port.
4. The types must be compatible (see [Types](#types)).
5. A node cannot be connected to itself, and an edge may not close a cycle. Cycles are rejected when the edge is created. They are not cut silently at run time.

### Kinds

A project has the system kinds, which are built in, plus the kinds of its use case. The use case of a project is the folder it is, when that folder is one of the examples under `examples/<name>/`; each use case defines its kinds in `examples/<name>/kinds.ts`. A folder that is not a use case has only the system kinds. A node of any other kind is reported as `node.unknown_kind`.

System kinds (built in):

| Kind (`type`) | Inputs | Output | Data |
| --- | --- | --- | --- |
| `calcNumber` | none | `out`: number | `value`, `initial` |
| `calcText` | none | `out`: text | `value`, `initial` |
| `calcDelay` | `in`: any | `out`: any | `ms` |
| `calcExec` | variadic `any` | `out`: any | `code`, `timeoutMs` |
| `preview` | `in`: text | none (sink) | `label`, `format` (`markdown` \| `text` \| `html`) |

Use-case kinds. A kind that several use cases share is kept as a separate copy in each:

| Kind (`type`) | Use case | Inputs | Output | Data |
| --- | --- | --- | --- | --- |
| `calcMatrix` | matrix-network | none | `out`: matrix | `text`: rows separated by `;` |
| `calcTranspose` | matrix-network | `in`: matrix | `out`: matrix | none |
| `calcDraw` | mnist | none | `out`: matrix, 1 × 784 | `pixels` |
| `calcLoad` | mnist | none | one output per key, type matrix; the output port id is the key id | `file`, `keys` |
| `calcMatAdd` | mnist, matrix-network | variadic `matrix` | `out`: matrix | none |
| `calcMatMul` | mnist, matrix-network | `a`: matrix, `b`: matrix | `out`: matrix | none |
| `calcActivate` | mnist, matrix-network | `in`: any | `out`: any | `fn` |
| `calcArgmax` | mnist | `in`: any | `out`: number | none |
| `calcAdd` | neural-network | variadic `number` | `out`: number | none |
| `calcFormat` | neural-network | `in`: number | `out`: text | `precision`, `grouping` |
| `httpRequest` | llm-benchmark (connector, see [connector.md](connector.md)) | variadic `text` | `out`: text | `label`, `method`, `url`, `headers`, `body`, `timeoutMs` |

Non-computing kinds, such as notes, are not listed here.

`calcMatMul` has the named ports `a` and `b`. Each is a fixed input, so a second wire into either one is refused.

## Blocks

A block is a node that contains or references a graph. Its ports come from that graph's boundary nodes.

### Boundary nodes

- `boundaryIn`: one handle on the output side. Data: `label` (text), `type` (a port type, default `any`). The node's id is the id of the port it exposes.
- `boundaryOut`: one handle on the input side. Data: `label`, `type`.

A graph's inputs are its `boundaryIn` nodes, and its outputs are its `boundaryOut` nodes.

A block input port `p` is the handle `in-p` on the block. A block output port `p` is the handle `out-p`.

### Cluster (`cluster`)

- `data`: `label`, and `graph`: `{ "nodes": [...], "edges": [...] }`. The inner graph uses the same model. Its nodes are not document nodes; ids are still unique across the whole document.
- Ports come from the inner boundary nodes.
- Inner node positions are coordinates on the inner graph's own canvas, kept as the user placed them. Moving the cluster does not move them.
- A cluster cannot contain another cluster or a boundary node. Boundary nodes stay outside.
- The inner graph is opened by the user (double click) and edited in place. Nothing inside is shown on the outer canvas: no hidden members, no member counts.

Grouping: every edge that crosses the boundary of the selection becomes one boundary node inside the cluster, `boundaryIn` for an incoming edge and `boundaryOut` for an outgoing one. The outer edge is rewired to the cluster's port. Dissolving reverses this. Each outer edge is reconnected to the inner node that the boundary node was wired to.

### Module reference (`graphRef`)

- `data`: `path`, a `.wg.json` file inside the project folder.
- Ports come from that file's boundary nodes. The reference does not copy the module, so editing the file changes every reference to it.
- A module may not reference itself, directly or through other modules. This is checked when the module is loaded and when it runs (`module.cycle`).

### Test inputs (`calcTestInput`)

Only meaningful in a module being tested.

- `data`: `value`, and `port`, the id of one of this module's `boundaryIn` nodes.
- A test run binds each test input to its port. In play runs it does nothing.

## Document rules

- Ids are unique across the whole document, including inside blocks.
- Unknown kinds and unknown data fields are kept and written back unchanged.
- A document with an unknown `format` or `version` is refused with `document.version`.
