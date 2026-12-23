# work-graph Implementation Status

This page tracks what is actually implemented in the repository and where the contract lives. Design intent and target architecture are in [DESIGN.md](DESIGN.md).

## Implemented

### Graph engine and protocol

- Graph document validation, typed ports, fixed/variadic/named inputs, clusters/blocks, module references, test inputs.
- In-process evaluation layer by layer: the nodes of one layer run at the same time, started in id order; the next layer starts when the layer has settled. Error root causes, blocked propagation.
- `engine/exec.ts`: `calcExec` child process with timeout and cancellation.
- Protocol draft and conformance cases in `protocol/`.

### Persistent runs and control

- `engine/run.ts` (`RunManager`, `RunStore`, `MemoryRunStore`):
  - statuses `pending / running / paused / stopping / stopped / succeeded / failed`;
  - pause holds before the next node (a running node finishes); a run may start `paused`;
  - step runs one top-level node with its block; layer step runs one layer and holds before the next;
  - a node is reported `running` from its start until it settles;
  - pause/resume/step/layer/stop/retry;
  - ordered persisted events: `run.state`, `node.state`, `port.state`, `checkpoint.saved`, `run.finished`;
  - each event is appended to the log as it happens; the whole record is saved only at state changes (start, pause, resume, end), because it carries the report and rewriting it per event dominated run time;
  - a node runs as soon as the gate lets it; its start event is written behind the log, not waited for;
  - if the event log cannot be written, the final record is still saved as `failed` with code `run.store.failed`;
  - recovery marks interrupted active runs `stopped` with `run.interrupted`;
  - `addCheckpoint` / `listCheckpoints`.
- `server/runStore.ts`: `FileRunStore` under `data/runs` (JSON records, JSONL event logs, checkpoint files). Replacing a
  record retries Windows lock errors (`EPERM`, `EBUSY`, `EACCES`) that occur while it is being read.
- `server/index.ts` run API:
  - `POST /api/runs` (optional `paused`), `GET /api/runs`, `GET /api/runs/:id`;
  - `GET /api/runs/:id/result`: `{ run, running, result, error? }`, the settled results and the nodes running now; an
    active run is read from memory, not from its record file;
  - `GET /api/runs/:id/events?after=N`, SSE with `follow=1`;
  - `GET /api/runs/:id/checkpoints`;
  - `POST /api/runs/:id/{pause,resume,step,layer,stop,retry}`;
  - legacy `POST /api/run` and `POST /api/test` wrappers.
- Per-node elapsed time: a `done` or `failed` node result carries `elapsedMs`, measured with a monotonic clock around
  the computation (the inner graph for a block). It is exposed through `/api/runs/:id/result` and `node.state` events,
  and the canvas shows it at the end of the node title once the node settles (`src/calc/calc.ts` `formatElapsed`).
- Data directory can be changed with `WORK_GRAPH_DATA_DIR`; default is `./data`.

### State store and checkpoints

- `engine/state.ts` (`LocalStateStore`):
  - scopes `run / graph / node`;
  - leases with key allowlists, TTL, renew, revoke;
  - atomic `stateOps`: `set`, `delete`, `compareAndSet`, `ifVersion`;
  - namespace revision and key versions;
  - JSON value validation;
  - persist callback with rollback on failure.
- `server/stateStore.ts`: `FileStateStore` atomic JSON persistence (leases intentionally in-memory).
- Checkpoints store state references (`scope`, `namespace`, `revision`) and metadata, not state copies.
- Docs: [protocol/state.md](../protocol/state.md).

### Flow

- `engine/flow.ts`:
  - `Flow<T>` envelope (`value`, `traceId`, `eventId`, `ts`, `partitionKey`, `schemaVersion`);
  - `ArtifactRef`, `flowOf`, `checkFlow`, validation;
  - `FlowChannel`: bounded FIFO, `block / drop / fail` overflow, `push / tryPush / pull / drain / close / stats`, `onChange`;
  - `MemoryArtifactStore`.
- Docs: [protocol/flow.md](../protocol/flow.md).
- Not wired into graph execution yet; current node execution is still value-mode.

### Preview / render node

- New node kind `preview`: one text input, no output handle (sink), `data.format` = `markdown | text | html`.
- `src/PreviewNode.tsx` renders:
  - `text`: `<pre>` with preserved whitespace and scrolling;
  - `markdown` / `html`: sandboxed `iframe` (`sandbox=""`, `srcDoc`) with base typing styles;
  - empty state when disconnected/no value.
- `src/preview.ts`: dependency-free Markdown renderer (headings, paragraphs, lists, blockquotes, fenced code, tables, inline emphasis/code/links) escaping raw HTML; HTML mode blocks scripts through the iframe sandbox; full HTML documents are passed through as-is.
- `engine/registry.ts`: `preview` kind (`role: 'preview'`, fixed `text` input, passthrough compute for the report value).
- `src/calc/calc.ts`, `src/calc/PixelIcon.tsx`, `src/nodeTypes.ts`: palette entry, icon, node component registration.
- Tests: `src/preview.test.ts`, `engine/test/preview.test.ts`.
- `examples/llm-benchmark` now uses one `calcExec` summary node (`leaderboard`) that computes average + ranking and returns HTML, wired directly to `previewReport` (`preview`, `format: html`). No boundaryOut/out nodes are needed for top-level reports.

### Connector kind and HTTP connector

- `engine/registry.ts`:
  - `Role` includes `connector`;
  - `ConnectorSpec` metadata (driver, operation, effects, idempotency, timeout, retry, secretRefs);
  - `httpRequest` kind: variadic text inputs, text output, default data, `http` driver metadata.
- `engine/context.ts`:
  - `Context.runConnector`;
  - `contextFor(host, control, { connector })`; without a runtime, connector nodes fail `connector.unavailable`.
- `engine/run.ts`: `RunManagerOptions.connector` passes the runtime into graph execution.
- `server/connector.ts`: `ProcessConnectorRuntime` executes connector requests through local process workers, validates outputs, maps errors to `connector.*` faults.
- `server/index.ts` wires `ProcessConnectorRuntime` into `RunManager`.
- Docs: [protocol/connector.md](../protocol/connector.md).

### Local process worker (`wg-worker/0`)

- `engine/worker.ts`: `runWorkerTask` client over stdio JSON Lines:
  - validates task;
  - spawns `engine/worker-host.mjs` per task;
  - parses JSONL envelopes, collects logs/metrics/result;
  - timeout and `AbortSignal` cancellation kill the worker;
  - maps failures to `worker.*`, `exec.timeout`, `run.cancelled`.
- `engine/worker-host.mjs`:
  - sequential task loop; captures console/stderr output as `task.log`;
  - runtime adapters implemented: `http`, `node`, `cli`;
  - HTTP sends `Idempotency-Key` when the task has one;
  - unknown runtime -> `runtime.unsupported`.
- Retry/idempotency in `server/connector.ts`: retryable worker failures retry with exponential backoff (cap 30 s), shared `idem-...` key, abort-aware backoff.
- No worker pool yet: one child process per task.
- Docs: [protocol/worker.md](../protocol/worker.md).

## Examples

- `examples/llm-benchmark/`: comprehensive LLM benchmark project:
  - `main.wg.json` / `main.layout.json`: benchmark prompt, three model branches via a reusable `graphRef` module, score aggregation, average score, leaderboard, notes;
  - `model-benchmark.wg.json` / `model-benchmark.layout.json`: constructs an OpenAI-compatible chat/completions request, calls it with `httpRequest`, extracts the answer, and scores it against the expected answer;
  - `README.md`: flow, scoring, offline mock usage, real gateway setup, limits;
  - `scripts/llm-benchmark-server.mjs`: local OpenAI-compatible mock (`npm run llm-benchmark-server`, default `http://127.0.0.1:8788`);
- `scripts/opencode-gateway.mjs`: local OpenAI-compatible gateway that injects `OPENCODE_API_KEY` from env or ignored `.env.local` and forwards to `${OPENCODE_BASE_URL}/chat/completions` (default pay-as-you-go base; Go subscriptions use `https://opencode.ai/inference/go/openai/v1`), with stable `x-opencode-session` and `User-Agent` headers (`npm run opencode-gateway`, default port 8788); never stores the key in graph files; covered by `server/test/opencode-gateway.test.ts`;
  - covered by `engine/test/examples.test.ts`.
- `examples/geo-workflow/`: local GEO (Generative Engine Optimization) visibility audit workflow:
  - `main.wg.json` / `main.layout.json`: brand/domain/competitor/engine/query inputs, three reusable `geo-engine.wg.json` instances (3 engines × 3 questions), HTML report and preview;
  - `geo-engine.wg.json` / `geo-engine.layout.json`: neutral OpenAI-compatible question request → `httpRequest` → answer evaluation for three questions;
  - project kind packages under `kinds/`: `geoLines`, `geoProfile`, `geoRequest`, `geoEvaluate`, `geoReport`, each with `kind.json`, `compute.ts`, and `tests.json`;
  - `scripts/geo-mock-server.mjs` (`npm run geo-mock`, default port 8790): deterministic OpenAI-compatible mock for the default fictional FlowPilot scenario;
  - `README.md`: flow, metric definitions, offline/real model setup, limits;
  - covered by `engine/test/geo-workflow.test.ts` (kind tests, full graph run against the mock, report metrics, layout coverage).
- Existing examples (`neural-network`, `matrix-network`, `mnist`) remain for quick demos; `src/examples/index.ts` lists all shipped example folders.

## Tests and commands

- `npm test` — engine, protocol conformance, layout, server store/connector tests.
- `npm run check` — client and server TypeScript checks.
- `npm run build` — type-check and production build.
- `npm run server` — local API on port 55554.
- `npm run llm-benchmark-server` — local OpenAI-compatible mock for `examples/llm-benchmark` on port 8788.
- `npm run geo-mock` — local OpenAI-compatible mock for `examples/geo-workflow` on port 8790.
- `npm run opencode-gateway` — local gateway that injects `OPENCODE_API_KEY` and forwards benchmark calls to OpenCode inference on port 8788.
- `npm run dev` — Vite client on port 55555 (proxies `/api`).

## Not implemented yet

- Connector secret providers/references, batch/stream connector lifecycle (`poll`, `ack`, checkpoint-bound offsets), automatic retry metadata for connector kinds beyond `httpRequest`.
- Worker pools, long-lived workers, registration/heartbeat/drain, concurrency limits, container/Kubernetes and cloud-function backends.
- FlowChannel integration into engine execution; streaming credits/acks, watermarks, dead-letter, order by partition.
- File/object artifact store (only in-memory artifact store exists).
- Checkpoint restore/rollback, node-level retry in place, effectful replay confirmation.
- Run history, event trace and checkpoint views in the UI. The canvas controls runs through `/api/runs*` and follows the run's event stream: each event asks `/result` once, and nothing is polled on a timer.
- Auth, multi-user, RBAC, remote deployment.

## Suggested next slices

1. Secret provider + `secretRefs` resolution, without writing secrets into graph documents or logs.
2. Worker profile registry/pooling while keeping `runWorkerTask` as the single-task interface; add container/function adapters behind the same protocol.
3. State-bound connector lifecycle: lease in task assignment, stateOps/checkpoint messages, resume support.
4. Flow integration: batch mode node execution, channel wiring/stats in run events, artifact file store.
5. UI: run history, event trace and checkpoint views on `/api/runs*` (run control and result following are done).

## Node kinds per use case

- System kinds are built in: `calcNumber`, `calcText`, `calcDelay`, `calcExec`, `preview`, `note`, `boundaryIn`, `boundaryOut`, `graphRef`, `calcTestInput`, `cluster`. They are `SYSTEM_KINDS` in `engine/registry.ts`, and their components are in `src/nodeTypes.ts`.
- Every other kind belongs to a use case, the example folder it is used in: `examples/<name>/kinds.ts` (engine side: ports, data, compute) and `examples/<name>/nodes.tsx` (canvas components and icons). A kind shared by use cases is copied into each of them.
- `examples/kinds.ts` lists the use cases. A project gets the system kinds plus its use case's; the server sets this from the project folder (`usecaseOf`, `host.kinds`), and the browser gets `usecase` in the project state.
- A node of a kind the project does not have draws as an unknown node, and the run reports `node.unknown_kind`.
- Nodes are added from the right-click menu on the canvas. The palette is gone.
