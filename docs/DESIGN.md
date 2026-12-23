# work-graph Design

## Status

Draft for implementation. This document supersedes the earlier calculator-only design and records the direction agreed in the architecture discussion.

The repository currently contains a working local editor, a local engine (`engine/`), an HTTP adapter (`server/`), and a draft protocol (`protocol/`, v0, not shipped). Sections marked **Current** describe what exists today. Sections marked **Target** describe the architecture to build over the next sessions.

Related documents:

- [AGENTS.md](../AGENTS.md): repository conventions and commands.
- [protocol/README.md](../protocol/README.md): protocol overview and conformance rules.
- [protocol/model.md](../protocol/model.md): document, ports, kinds, blocks.
- [protocol/lifecycle.md](../protocol/lifecycle.md): run states, stepping, errors.
- [protocol/commands.md](../protocol/commands.md): commands and error codes.
- [protocol/events.md](../protocol/events.md): server-sent events.

## 1. Positioning

work-graph is a self-hosted, minimalist visual dataflow engine and runtime platform (comparable in deployment model to self-hosted n8n, Prefect, or Jenkins for trusted teams).

It lets a user draw a directed graph, manage backend-hosted projects in the browser, run them in isolated project runtimes, and inspect what happened at every node. The backend owns project creation, workspace storage, runtime isolation, and execution; the browser is the operator console and graph editor.

### 1.1 What it is

- A visual dataflow language and engine: nodes, typed ports, edges, blocks, runs.
- A backend-hosted runtime platform where each project owns an isolated workspace, run history, state store, secret vault, kind cache, and subprocess execution context (`cwd` and sanitized `env`).
- A control and observability surface for data flows, connectors, and operational rules.
- A tool for Forward Deployed Engineers (FDEs) and developers to turn a business flow into an executable, testable, versionable artifact (target: one independent Git repository per project).

### 1.2 What it is not

- **Not Dify.** It is not an LLM application platform, model marketplace, RAG platform, or multi-tenant AI service. An LLM call, if ever needed, is just another connector/worker node, not the center of the product.
- **Not Unreal Blueprint.** It shares the visual-scripting idea (typed graph, engine, protocol), but does not model actors, events, object lifetimes, or a game world. It is closer to a small dataflow function graph than a full event-driven Blueprint VM.
- **Not a log platform.** It does not ingest, store, index, or stream terabytes of logs. It defines rules, replays samples, diagnoses incidents, and audits behavior; a data-plane system such as Kafka, Flink, Loki, or ClickHouse does the heavy lifting.
- **Not a multi-tenant SaaS in v1.** Designed for trusted users in a self-hosted runtime; no multi-tenant accounts, RBAC, or untrusted container sandboxing in the first version (isolation focuses on per-project storage, secrets, `cwd`, and `env`).

### 1.3 The control-plane / data-plane split

The most important architectural rule:

> Backend services are the data plane. The graph is the control and observability plane, not the wire through which production data flows.

- The data plane owns ingestion, buffering, storage, high-throughput processing, retries, and delivery to downstream systems.
- The graph defines rules, issues control commands, and displays summarized state and sampled traces.
- The graph must never be a required hop in a production data path. If the canvas or engine is down, the data plane keeps running.
- Raw event payloads and high-frequency per-event updates stay in the data plane. The graph receives aggregates, node state, metrics, edge statistics, and trace references.

The DJ console / main switchboard analogy is useful: the console shows levels and routes, and sends commands, while the audio engine or power circuit does the work. The console is not the current.

## 2. Goals and Non-Goals

### Goals

- Keep graph documents as plain, serializable, diff-friendly JSON.
- Separate the document (definition), run state, business state, and event payloads.
- Make **state control** and **flow propagation** first-class runtime concepts.
- Make connectors ordinary function nodes in the authoring model, with explicit runtime capabilities.
- Support interchangeable execution backends: local processes, containers, and cloud functions.
- Provide deterministic tests and protocol conformance for engine behavior.
- Make failures traceable: node state, attempt, root cause, blocked-by, inputs, checkpoints, and replay.
- Keep the core self-contained; run the full platform on a single host without external infrastructure, with project creation, management, and runtime isolation owned by the backend.

### Non-Goals

- High-throughput log ingestion or storage.
- Distributed scheduling and multi-region execution in the first iteration.
- A plugin marketplace or model provider ecosystem.
- Multi-user live collaboration.
- Replacing Kafka/Flink/Temporal/Airflow/Dify. work-graph is the definition, testing, and operations layer that can sit beside them.
- Implicit iteration, broadcasting, or merging. Each wire passes one value, one batch, or one stream handle explicitly.
- Hiding state inside node closures or global variables.

## 3. Design Principles

1. **Definition, runtime state, and payload are separate.**
   - `node.data` holds configuration only.
   - Offset, cursor, attempt count, results, and checkpoints live in a store.
   - Secrets are referenced by name, never stored in the document.
   - Large values travel by artifact reference, not inline in the graph or UI events.

2. **State control is explicit.**
   - A run is a persistent aggregate, not a function call that vanishes.
   - Every state transition is observable and recoverable.
   - State changes are explicit operations (`stateOps`) committed by the engine/state store, not side effects hidden inside a worker.

3. **Flow propagation is explicit.**
   - Edges have a propagation mode: `value`, `batch`, or `stream`.
   - Runtime edges are channels with bounded buffers, backpressure, checkpoints, and summary statistics.
   - The document stores topology, not runtime channel contents.

4. **Connectors are capability-bearing function nodes.**
   - A connector has ports and configuration like any node.
   - It also declares effects, retry/idempotency policy, secret references, and timeout.
   - Its runtime may expose lifecycle hooks (`open`, `poll`, `ack`, `checkpoint`, `close`) in addition to `invoke`.

5. **The worker is an execution capability, not a node kind.**
   - Language/runtime, isolation backend, and placement are separate dimensions.
   - A node declares what runtime it needs; the scheduler matches it to a worker profile.

6. **The engine is the single source of truth.**
   - The view keeps a copy only to render and issue commands.
   - Workers are stateless with respect to authority: they receive tasks and propose results/state changes; the engine validates and commits them.
   - Protocol changes are written in `protocol/` before or with implementation.

7. **Single-host runtime first, production-compatible boundaries.**
   - Self-hosted mode runs with isolated child processes, file-backed per-project `repo/` and `runtime/` directories (`runs/`, `state.json`, `secrets.json`, `work/`), and in-memory channels.
   - Each project's definition (`repo/`) stays separate from runtime state/secrets (`runtime/`) so each project can be managed as an independent Git repository.
   - The same interfaces can later be backed by a queue, object store, container runtime, or cloud function adapter.

## 4. Current Architecture

```text
Browser (React Flow editor)                    Local server
src/App.tsx -> src/calc, src/graph, ...         server/index.ts
       |  POST /api/run, /api/test ------------------> engine/index.ts
       |  project routes ----------------------------> server/project.ts
       |  SSE project/events <------------------------ server/project.ts
       +-- localStorage autosave, .wg.json import/export
```

| Path | Current role |
| --- | --- |
| `src/` | React editor, canvas, node renderers, menus, dialogs, document helpers |
| `engine/` | Graph model, registry, ports, blocks, run evaluation, exec child process |
| `server/` | HTTP adapter over the engine; project folder routes; SSE file changes |
| `protocol/` | Draft contract: model, commands, events, lifecycle, conformance cases |
| `docs/` | Design notes and decisions |

Current limitations relevant to this design:

- `runGraph` evaluates a whole graph once and returns a report. There is no persistent run, attempt history, pause/resume, retry, or replay.
- Runtime edges carry values only; there is no batch/stream mode, channel, backpressure, or edge statistics.
- Runtime state is not stored. `node.data` is configuration; no StateStore exists.
- Node kinds are compute/load/block/boundary/test/note. There is no connector role.
- `calcExec` runs code in a Node child process with a timeout. Other compute kinds run in-process.
- `protocol/events.md` says events are not replayed; clients resync snapshots after reconnect. This is insufficient for run control.
- The protocol describes stepping, pause/backtracking, and effect rules as draft items; they are not implemented yet.

## 5. Target Architecture

```text
┌──────────────────────────────────────────────┐
│ View / Operator Console (src/)               │
│ canvas, controls, status, trace drill-down   │
└───────────────────┬──────────────────────────┘
                    │ control commands / events
                    ▼
┌──────────────────────────────────────────────┐
│ Control API (server/)                        │
│ commands, queries, SSE/WS event delivery     │
└───────────────────┬──────────────────────────┘
                    │
        ┌───────────┴────────────┐
        ▼                        ▼
┌──────────────────┐    ┌────────────────────┐
│ Engine           │    │ Persistent stores  │
│ scheduler, runs  │◄──►│ RunStore/EventLog  │
│ retries, leases  │    │ StateStore         │
│ checkpoints      │    │ ArtifactStore      │
└────────┬─────────┘    └────────────────────┘
         │ task.assign / task events (worker protocol)
         ▼
┌──────────────────┐    ┌────────────────────┐
│ Worker Runtime   │    │ Flow Channels      │
│ process/container│◄──►│ value/batch/stream │
│ function pools   │    │ queues, credits    │
└────────┬─────────┘    └─────────┬──────────┘
         │                        │
         ▼                        ▼
  Compute + connectors      External data plane
  (HTTP, DB, MQ, CLI,       (Kafka, Flink, Loki,
   Python/Node/Docker,       object storage, SaaS)
   cloud functions)
```

Responsibilities:

- **View**: edits the document, sends control commands, renders state and metrics. Holds no graph semantics and never receives the full data firehose.
- **Control API**: authenticates/authorizes in future versions, validates commands, forwards to the engine, streams events with sequence numbers, supports resume from snapshot.
- **Engine**: plans and schedules runs, tracks node states, matches workers, enforces retries/timeouts/cancellation, validates outputs, commits state/checkpoints, records traces.
- **RunStore / EventLog**: durable run state, node/attempt results, ordered events, snapshots, replay data.
- **StateStore**: durable business/runtime state keyed by scope; leases, compare-and-set, checkpoints.
- **ArtifactStore**: large inputs/outputs referenced from flow envelopes and task payloads.
- **Workers**: execute compute or connector tasks; stateless; obtain state and secrets through scoped leases.
- **Flow Channels**: move envelopes between stages; bounded, observable, resumable.

## 6. Document Model

### 6.1 Document

```json
{
  "format": "work-graph",
  "version": 1,
  "nodes": [],
  "edges": []
}
```

Rules remain as in `AGENTS.md` and `protocol/model.md`:

- Plain JSON, canonical form where practical, `.wg.json` files. Node positions are layout: they live in the `.layout.json` beside the graph, so moving nodes does not change the graph file.
- Unknown node kinds and unknown data fields are preserved and written back unchanged.
- Unknown document `format`/`version` is refused.
- Node/edge ids are stable and unique.
- `node.data` is configuration only. Never store secrets, run results, offsets, or cursors there.
- Document edges express topology and configuration, not payload or runtime channel state.

### 6.2 Node roles

Current roles in `engine/registry.ts`:

- `compute`: pure function node with fixed/variadic inputs and one output.
- `load`: one output per loaded key.
- `block`: cluster or module reference; resolves ports from boundary nodes.
- `boundaryIn` / `boundaryOut`: block/module ports.
- `testInput`: test-mode binding to a boundary input.
- `note`: documentation only.

Target addition:

- `connector`: a function-like node with external effects. It has normal ports and configuration, plus effect/retry/secret/idempotency metadata. It may run in a normal worker or a dedicated connector pool.

Optional future roles:

- `state` / `variable`: explicit graph-level state reads/writes, if state operations need a first-class visual representation rather than being hidden in connector/function config.
- `trigger` / `source`: long-running or event-driven entry point, if continuous runs are added later.

### 6.3 Ports and types

Current port types: `number`, `matrix`, `text`, `any`. Type matching: equal types or either side `any`.

Target considerations:

- Add `blob` / `artifact` or treat artifacts as an envelope reference that can carry any type without inlining bytes.
- Keep connection rules: fixed input accepts one wire; variadic input accepts ordered numbered wires; reject cycles unless an explicit feedback/iteration kind is introduced later.
- The document refuses self-loops and cycles. Streaming does not change this: a pipeline stage graph is still a DAG; iteration is an explicit node kind, not a back edge.

## 7. State and Control

This is the first runtime pillar.

### 7.1 Run and node state machines

Run states:

```text
pending -> running -> paused -> running -> succeeded
                    -> stopping -> stopped
                    -> failed
```

Node states (extend current `waiting/done/failed/blocked`):

```text
idle -> waiting -> ready -> running -> retrying -> succeeded
                                  |            -> failed
                                  |            -> blocked
                                  |            -> skipped
                                  |            -> cancelled
```

Node records keep at least:

- `runId`, `nodeId`, `path`, `attempt`, `seq`
- `state`, `startedAt`, `endedAt`
- `inputSummary`, `outputSummary`
- `error { code, message, retryable, line? }`
- `rootCause`, `blockedBy`
- `checkpointId`, `metrics`

Existing semantics to preserve:

- A failed node fails alone; downstream nodes become `blocked`.
- A block/cluster failure reports the inner node path and root cause.
- Test mode binds test inputs to boundary inputs and refuses to run on missing/duplicate bindings.
- Computation errors carry protocol error codes and optional code line numbers.

### 7.2 Persistent run store

A run must survive a page refresh and, when appropriate, a backend restart.

**Local implementation:** a single SQLite database (or another file-backed store behind the same interfaces). Store:

- run metadata and state;
- node/attempt results;
- ordered run events with sequence numbers and snapshots;
- checkpoints/state versions;
- trace summaries and sampled inputs/outputs.

Events are append-only. The client can:

- load a snapshot of a run;
- resume events after a `seq`;
- query a node's full output on demand;
- replay a run or a segment.

The event stream is at-least-once and deduplicated by `(runId, seq)`.

### 7.3 StateStore

State scopes:

- **run**: per-run temporary state, node attempt data, checkpoints.
- **node/connector**: cursor, offset, page token, last success timestamp, keyed by node or connector instance.
- **graph**: durable business state shared across runs, such as counters, dedupe sets, feature flags, or last processed event time.

Rules:

- Workers never own authoritative state.
- A task receives a scoped `state` lease, not unrestricted access.
- State mutations are explicit `stateOps` committed atomically by the engine, e.g. `set`, `delete`, future `compareAndSet`.
- A checkpoint is committed only after the engine persists it and acknowledges it.
- Uncommitted state from a failed/crashed attempt is discarded.
- State schemas are versioned; incompatible state changes require migration.
- Retention/TTL is explicit per scope.

### 7.4 Control commands and events

Target engine/client protocol additions:

Commands:

```text
run.start      { mode, input?, checkpoint? }
run.pause
run.resume
run.step
run.stop
run.retry      { nodeId?, attempt? }
run.replay     { fromNode?, traceId?, timeRange? }
state.get      { scope, key }
```

Events:

```text
run.state.changed
node.state.changed    { runId, seq, nodeId, path, state, attempt, ... }
edge.flow.stats       { count, rate, bytes, lag, lastEventId, state }
checkpoint.saved
run.finished
```

Requirements:

- Events carry `runId` and monotonic `seq`; reconnects resume from a cursor.
- Full values are fetched on demand; events carry summaries (e.g. matrix shape) and references.
- Human-triggered replay creates a new run/attempt lineage rather than mutating old results.
- The view never computes graph semantics.

### 7.5 Retry, idempotency, and effects

- Execution is at-least-once by default.
- Retry policy is part of connector/node capability and run control.
- Pure compute nodes may be retried freely.
- Effectful nodes need `effects: true` and an `idempotencyKey` (for example `runId:nodeId:eventId`); sinks must deduplicate or be naturally idempotent.
- Retryable failures (timeout, rate limit, transient network) retry with backoff.
- Non-retryable failures (validation, auth, type mismatch) fail fast.
- Execution can be cancelled via abort signal or by terminating a process/container/invocation.

## 8. Flow Propagation

This is the second runtime pillar.

### 8.1 Propagation modes

Each node/port declares or implies one of:

- `value`: one typed value ready at a point in time. Current default.
- `batch`: a bounded list of records/values. Used for log samples, bulk transforms, and connector polls.
- `stream`: a long-running logical channel of envelopes. In local mode it may be backed by a bounded queue; in production by a queue/stream system.

The document remains the same graph definition; mode is part of the node/link contract and runtime channel configuration.

### 8.2 Flow envelope

Runtime propagation carries an envelope, not just a raw value:

```ts
interface Flow<T> {
  value: T;
  meta: {
    traceId: string;
    eventId?: string;
    ts?: number;
    partitionKey?: string;
    schemaVersion?: number;
  };
}
```

Large values use an artifact reference:

```json
{ "ref": "artifact://runs/run-1/parse/out" }
```

The UI receives summaries and sampled traces, not all payloads.

### 8.3 Channels

A runtime edge is a channel with:

- bounded buffer and a full-buffer policy (block/backpressure, drop, or fail);
- ordering by `partitionKey` where needed;
- credit/ack flow control for streaming;
- checkpoint positions (eventId or offset) stored in StateStore;
- dead-letter/retry handling for failed records;
- stats: rate, bytes, lag, last event, health state.

Streaming checkpoints advance only after downstream persistence/ack. At minimum, batch mode should land first; streaming should not be added until checkpointing and backpressure are proven.

### 8.4 Delivery boundary

Logs and enterprise events remain in the data plane. The graph engine may:

- process bounded samples for design/testing;
- execute low-volume rules/routes directly;
- produce a run plan/ruleset that a stream processor executes;
- display summarized channel health and sampled traces from the data plane.

It is not the collector, message broker, log index, or long-term store.

## 9. Connectors

Connectors are the third pillar, but in the authoring model they are just function nodes with extra capability metadata.

### 9.1 Node shape

A connector kind declares normal ports plus:

```ts
interface ConnectorSpec {
  driver: 'http' | 'sql' | 'mq' | 'file' | 'webhook' | string;
  operation?: string;
  configSchema?: unknown;
  secretRefs?: string[];
  effects: true;
  retry?: {
    maxAttempts: number;
    backoffMs: number;
    retryOn?: string[];
  };
  idempotency?: 'none' | 'key' | 'natural';
  timeoutMs?: number;
}
```

Authoring view:

- Same palette, ports, edges, block composition, and testing as other nodes.
- `node.data` holds non-secret configuration, e.g. URL, method, SQL template, topic, command.
- Secrets are references resolved by the runtime, e.g. `secret:stripe.key`.

### 9.2 Runtime contract

Compute nodes implement:

```ts
compute(data, inputs, ctx): Promise<Value> | AsyncIterable<Flow>
```

Connectors may also implement lifecycle hooks:

```ts
open(data, ctx): Promise<void>
invoke(data, inputs, ctx): Promise<Value>
poll(data, ctx): Promise<Flow[]>
ack(data, result, ctx): Promise<void>
checkpoint(data, ctx): Promise<void>
close(data, ctx): Promise<void>
```

`ctx` provides:

- run/node/attempt identity and cancellation signal;
- scoped state access;
- secret access through short-lived materialization;
- flow emission and trace/metric hooks;
- retry policy and deadline.

### 9.3 Required connector behavior

- No secret values in documents, logs, events, or task envelopes.
- Timeouts and cancellation always honored.
- Errors classified as retryable/non-retryable.
- Idempotency key supplied for effectful actions.
- Cursor/offset advanced only after checkpoint commit.
- CLI connectors use argument arrays, allowlists, no shell string concatenation.
- Worker/connector pools can be separated by capability: `compute` (no network by default) vs `connector` (network/secrets).

### 9.4 First connectors

Likely first two drivers:

1. `httpRequest`: request/response, tests side-effect semantics, secrets, retry, timeout.
2. `fileBatch` or `logBatch`: bounded sample/batch input, artifact output, replay tests.

Streaming connectors (Kafka, file tail, webhook listener) come after Flow/checkpoint support.

## 10. Workers and Execution Backends

### 10.1 Three orthogonal dimensions

Do not model worker types as a flat choice between Python, Node, CLI, and Docker.

1. **Runtime/tool**: Node, Python, CLI commands, other language runtimes.
2. **Packaging environment**: host process, venv/conda, container image, function bundle.
3. **Isolation/placement backend**: in-process, child process, Docker/Kubernetes, cloud function, remote worker.

A worker profile advertises capabilities:

```ts
interface WorkerProfile {
  workerId: string;
  runtime: 'node' | 'python' | 'process' | 'container' | 'function';
  version?: string;
  image?: string;
  labels: string[];             // pandas, dbt, gpu, ...
  capabilities: {
    modes: Array<'value' | 'batch' | 'stream'>;
    network: boolean;
    secretScopes: string[];
    maxConcurrency: number;
    gpu?: boolean;
  };
}
```

A node declares requirements:

```ts
interface NodeRuntime {
  kind: 'node' | 'python' | 'cli' | 'container' | 'function';
  requires?: string[];          // e.g. ['python:3.12', 'pandas']
  isolation?: 'in-process' | 'process' | 'container';
  image?: string;               // digest-pinned when possible
  command?: string[];
  mode?: 'value' | 'batch' | 'stream';
}
```

Scheduler rule:

```text
node.runtime requirements ⊆ worker profile capabilities
and node requires network/secrets that worker profile allows
and worker has capacity
```

### 10.2 Backends

| Backend | Description | Use |
| --- | --- | --- |
| in-process | Engine calls pure compute directly | Built-in pure kinds, fastest |
| process | Child process/worker pool for Node/Python/CLI | Local dev, trusted scripts, custom dependencies |
| container | Docker/Podman locally; Kubernetes Job/Pod in cluster | Untrusted code, conflicting dependencies, isolation |
| function | Cloud function invocation (sync or async/queue) | Elastic batch, stateless compute, short tasks |

Cloud functions:

- Are valid workers through a `function` adapter.
- Must be stateless: state/checkpoints in StateStore, large results in ArtifactStore.
- Use sync invoke for short tasks; use async/queue + result callback/polling for longer tasks.
- Must respect function timeout/memory limits; engine splits work or uses a long-lived backend when needed.
- Streaming connectors are generally a poor fit for functions; use a connector worker when continuous consumption is required.
- Cold starts should be modeled as latency metrics; warm pools are optional.

### 10.3 Security boundary

- Untrusted/user code runs in a process or container, never in the engine process.
- Containers default to non-root, read-only root filesystem, no network or allowlisted egress, temporary workspace only, resource/time limits, and digest-pinned images.
- Compute pools and connector pools are separate; connectors alone get secret/network capabilities.
- Secrets are injected as short-lived credentials and redacted from logs.
- Workers never receive the full document or unrelated state.

## 11. Worker Protocol (Target: `wg-worker/0`)

This protocol is separate from the client/control protocol. A worker only sees tasks.

### 11.1 Transport and envelope

Transport is pluggable:

- local persistent workers: JSON Lines over stdio, or WebSocket/gRPC;
- containers: same as local worker, launched per task/pool;
- cloud functions: HTTP sync invoke, async invoke + result queue/callback.

Envelope:

```json
{
  "protocol": "wg-worker/0",
  "type": "task.assign",
  "id": "msg-01",
  "taskId": "task-123",
  "seq": 1,
  "payload": {}
}
```

### 11.2 Messages

| Direction | Type | Purpose |
| --- | --- | --- |
| worker -> engine | `worker.hello` | Advertise runtime/profile/capabilities (long-lived workers) |
| engine -> worker | `worker.registered` | Acknowledge registration |
| worker -> engine | `worker.heartbeat` | Keep worker alive and report load |
| worker -> engine | `worker.drain` | Stop accepting new tasks |
| engine -> worker | `task.assign` | Dispatch one node task with attempt/lease/config/inputs |
| worker -> engine | `task.started` | Task began executing |
| worker -> engine | `task.progress` | Optional progress ratio/message |
| worker -> engine | `task.out` | Streaming/batch output for a port (or artifact ref) |
| worker -> engine | `task.log` | Structured log line (redacted) |
| worker -> engine | `task.metric` | Custom task metric |
| worker -> engine | `task.checkpoint` | Propose `stateOps` and resume token |
| engine -> worker | `checkpoint.ack` | Checkpoint persisted; safe to advance cursor |
| worker -> engine | `task.completed` | Final outputs and optional stateOps |
| worker -> engine | `task.failed` | Structured error, retryable flag |
| worker -> engine | `task.cancelled` | Cancellation acknowledged |
| engine -> worker | `task.cancel` | Abort task |
| engine -> worker | `task.credit` | Flow-control credit for output emission |
| worker -> engine | `task.heartbeat` | Lease renewal for long-lived tasks |

### 11.3 Task assignment

```json
{
  "type": "task.assign",
  "taskId": "task-123",
  "payload": {
    "runId": "run-1",
    "nodeId": "parse",
    "path": [],
    "attempt": 1,
    "mode": "batch",
    "runtime": { "kind": "python", "requires": ["python:3.12", "pandas"] },
    "config": { "columns": ["ts", "level", "msg"] },
    "inputs": {
      "in-0": { "type": "any", "ref": "artifact://runs/run-1/input/batch-1" }
    },
    "state": {
      "lease": "state-lease-01",
      "scope": "connector",
      "keys": ["cursor", "lastEventId"]
    },
    "secrets": ["apiKey"],
    "idempotencyKey": "run-1:parse:1",
    "deadline": "2026-12-22T12:00:00Z"
  }
}
```

Rules:

- Worker does not know the graph, only the task.
- `config` contains no secrets; `secrets` contains references only.
- Large inputs/outputs use artifact references; inline values are small.
- `state.lease` is a scoped handle, not full state.
- Worker events are sequenced per task; `(taskId, attempt, seq)` is idempotent.
- A task without a heartbeat/result past its lease is retried on another compatible worker.

### 11.4 State and checkpoints

```json
{
  "type": "task.checkpoint",
  "taskId": "task-123",
  "seq": 6,
  "payload": {
    "checkpointId": "cp-01",
    "stateOps": [
      { "op": "set", "key": "cursor", "value": "991823" }
    ]
  }
}
```

- Engine applies `stateOps` atomically and persists the checkpoint before replying `checkpoint.ack`.
- Worker advances only after acknowledgement.
- Final `task.completed` may include `stateOps`; the engine commits them with the node result.
- State conflicts fail with a protocol error and may retry from the latest state version.

### 11.5 Final messages and errors

```json
{
  "type": "task.completed",
  "taskId": "task-123",
  "seq": 10,
  "payload": {
    "outputs": { "out": { "type": "text", "value": "ok" } },
    "stateOps": [{ "op": "set", "key": "cursor", "value": "991823" }],
    "metrics": { "rows.processed": 1000 }
  }
}
```

```json
{
  "type": "task.failed",
  "taskId": "task-123",
  "seq": 10,
  "payload": {
    "error": {
      "code": "connector.rate_limited",
      "message": "upstream rate limited",
      "retryable": true
    }
  }
}
```

Error categories:

- `runtime.unavailable`, `task.rejected`: capacity/placement issue, retry elsewhere.
- `exec.timeout`: deadline exceeded, retry per policy.
- `exec.bad_output`: output fails port type validation, non-retryable.
- `connector.auth_failed`: fix secret/config, non-retryable.
- `connector.rate_limited`: backoff and retry.
- `task.cancelled`: user/system cancellation.

### 11.6 Engine normalization

The engine converts worker protocol events into run/control events:

- `task.started/completed/failed` -> `node.state.changed` with `attempt`, summary, root cause.
- `task.out` -> channel delivery; only periodic `edge.flow.stats` go to the UI.
- `task.checkpoint` -> `checkpoint.saved`.
- `task.failed` -> retry decision, downstream `blocked`, error tracing.

Workers never send directly to the canvas.

## 12. UI and Interaction Model (Target)

Current interactions to preserve:

- drag to move nodes, drag between handles to connect; dragging moves only the dragged nodes, so they may overlap others;
- right-click 按层排布 lays out the selection (or the whole open graph) as layers, left to right by data flow, placing standalone and orphan nodes in their own leftmost column and ignoring dashed note/test links;
- select and delete;
- mouse wheel/pinch zoom, drag empty canvas to pan;
- controls, fit view, minimap;
- Ctrl+C/Ctrl+X/Ctrl+V copy, cut, paste nodes and internal edges; Ctrl+A select all;
- Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) undo and redo of the whole open document, layout moves included, up to 100 steps. One drag, one typed run in a field, and one delete (wires and nodes) are one step. Selection and measured sizes are not edits. Loading a file from disk or switching files starts the history over;
- grouping into compact clusters and dissolving; cluster internals visible only when opened;
- subgraph nodes referencing project graphs; test inputs bound to boundary inputs;
- import/export `.wg.json`, examples, project folder with `main.wg.json` and its `main.layout.json`;
- run/play/reset and timeline reveal of results.

Target additions:

- Run control bar: start, pause/resume, stop, step/retry/replay.
- Node badges/status overlays: running, retrying, failed, blocked, waiting; attempt count.
- Edge/channel stats: rate, lag, bytes, backpressure state; sampled trace drill-down.
- Run history and trace viewer: node attempts, inputs/output summaries, error root cause, checkpoint lineage.
- Connector configuration forms generated from `configSchema`; secret references shown as references only.
- Replay dialog: from node, traceId, or time range; clearly create a new run/attempt lineage.
- Keep cluster presentation compact: no member counts, badges, or previews on the collapsed cluster node.

## 13. Testing and Verification

- Engine unit tests under `engine/test/` with a fake `Host`, fake worker runtime, and in-memory stores.
- Protocol conformance cases in `protocol/conformance/` remain data-only and run through the test suite.
- Add conformance cases for run state transitions, retries/attempts, stateOps/checkpoints, cancellation, connector effect/idempotency, flow mode/backpressure, worker protocol mapping.
- Deterministic tests for new behavior: inject a clock and ids; never rely on real timers where avoidable.
- `npm test`, `npm run check`, and `npm run build` before committing per `AGENTS.md`.
- UI layout/styling/interaction verification is done by the user; code/type/build checks do not prove visuals.

## 14. Implementation Plan for Next Sessions

Each phase should leave the repo runnable and tested. Do not build streaming before persistent state/checkpointing works.

### Phase 0: Protocol baseline

- Update `protocol/` documents and conformance README to reflect the target contracts:
  - run state, attempts, retries, pause/resume/stop/step/replay;
  - event sequence/cursor/snapshot and resume;
  - state scopes/leases/stateOps/checkpoints;
  - propagation modes and edge stats;
  - connector kind capability fields;
  - worker protocol (`protocol/worker.md` or equivalent).
- Keep current code passing; make protocol changes additive first.
- Acceptance: conformance cases describe new behavior; engine tests still pass.

### Phase 1: Persistent runs and state control

- Add RunStore/EventLog and StateStore interfaces with local implementations (SQLite or file-backed; isolate behind interfaces).
- Replace one-shot `runGraph` as the only API with a `Run` lifecycle used by `server/`:
  - create run, assign runId, persist node results/attempts/events;
  - support pause/resume/cancel and retry of failed nodes (with attempt numbers);
  - expose snapshots and event resume by `seq`;
  - keep existing `/api/run` and `/api/test` behavior as adapters where needed.
- Add `node.state.changed`, `run.state.changed`, checkpoint events to client event stream.
- Add deterministic tests for state transitions, blocked/root cause, attempted retries, resume after reconnect.
- Acceptance: a run survives page reload/backend restart; client can resume events; retry and cancel work; all existing conformance tests pass.

### Phase 2: Flow envelopes and batch channels

- Introduce `Flow<T>` envelope with trace/event metadata and artifact references.
- Add node/edge propagation mode (`value` first, then `batch`).
- Implement in-memory bounded channels with stats and backpressure for local runs.
- Add artifact reference handling for large inputs/outputs; avoid putting payload bytes in graph documents or UI events.
- Tests for ordering, batch boundaries, failure propagation, artifact refs, stats.
- Acceptance: a bounded batch pipeline runs end-to-end; UI sees node states and edge summaries, not all payloads.

### Phase 3: Connector kind and process workers

- Add `role: 'connector'` kind metadata: effects, connector config, retry/idempotency, timeout, secret refs.
- Define `ctx` capabilities: scoped state, secrets materialization, cancellation, trace/metrics, flow emission.
- Extract the current `calcExec` child-process mechanism into a reusable process worker protocol (`wg-worker/0`) with JSON Lines stdio.
- Add Node/Python/CLI process adapters; implement `httpRequest` connector first, plus a batch/file source for tests.
- Add secret provider interface and local implementation; never serialize secrets into documents/tasks/logs.
- Acceptance: HTTP connector runs through a worker, has timeout/retry/idempotency/secret tests; existing compute kinds can stay in-process or move to process workers unchanged.

### Phase 4: Worker profiles and container/function backends

- Add worker registry/profiles and scheduler matching by runtime, labels, modes, network, secret scopes, capacity.
- Add container backend locally (Docker/Podman) with non-root/read-only/no-network defaults and resource limits.
- Add cloud-function/HTTP function adapter with sync and async/queue modes; model timeout/cold-start behavior.
- Separate compute and connector pools.
- Acceptance: the same connector/Python task can run in process and container; a stateless batch task can run as a function; scheduling tests cover capability matching, leases, crash retry.

### Phase 5: Streaming, operator console, FDE workflows

- Add `stream` mode with credits/ack, bounded queues, checkpoint/resume, dead-letter, partition ordering.
- Add run history/trace viewer, replay by traceId/time range/node, connector config forms, audit log.
- Add log-oriented examples: sample log replay, rule tests, bad-case regression; document that high-throughput execution belongs in external data plane.
- Optional: rule export/compile to external processor definitions.
- Acceptance: local bounded stream pipeline resumes from checkpoint after worker crash; replay creates a new run with lineage; audit/trace views work.

### Deferred / only if needed

- Graph-level `state` nodes for explicit variable reads/writes.
- Trigger/schedule nodes and continuous runs.
- Multi-user collaboration, RBAC, remote deployment orchestration.
- LLM/AI connector nodes (as ordinary connectors/workers, never core).
- Plugin marketplace, model provider registry, RAG/knowledge base.

## 15. Open Questions

1. **Local persistence choice**: SQLite built into the Node backend vs a file-backed JSON event store. Prefer SQLite behind interfaces if available; keep schema migration rules explicit.
2. **Run event retention**: how long to keep full payloads/traces vs summaries; default sampling and TTL.
3. **State schema**: exact key/value encoding and compare-and-set API; how state migrations are versioned per graph/connector.
4. **Artifact store**: local filesystem directory layout vs content-addressed storage; garbage collection tied to runs.
5. **Secret provider**: environment variables and OS keychain for local; external vault in deployed mode.
6. **Fork/replay semantics**: replay from a node clones state/checkpoint or starts fresh; effects require explicit confirmation.
7. **Streaming cycle/iteration**: keep DAG-only and add explicit iteration nodes, or add a controlled feedback construct later.
8. **Worker protocol transport**: stdio JSON Lines for local; choose HTTP vs gRPC vs WebSocket for remote workers; define auth between engine and workers.
9. **Connector packaging**: are connectors part of engine registry, separate packages, or plugin manifests loaded by workers?
10. **UI state transport**: reuse the existing SSE `/api/events` with sequence+cursor, or add a separate run event endpoint; avoid mixing document events and runtime events if it complicates resume.
11. **Where connectors run first**: same process worker pool or dedicated connector worker process; recommend separate pool once network/secrets are introduced.
