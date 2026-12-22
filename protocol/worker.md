# Worker protocol (`wg-worker/0`)

The worker protocol lets the engine hand one task to an execution backend and receive events/results without exposing the graph document. `wg-worker/0` is implemented locally with one child process per task over stdio JSON Lines. Pools, registration, containers, cloud functions, state leases, checkpoints, and streaming credits are target work.

## Envelope

Every message is one JSON line:

```json
{
  "protocol": "wg-worker/0",
  "type": "task.assign",
  "id": "msg-ab12cd34",
  "taskId": "task-ab12cd34",
  "seq": 1,
  "payload": {}
}
```

- `protocol` is always `wg-worker/0`.
- `id` identifies the message for deduplication/debugging.
- `taskId` identifies the task; `seq` increases per task on worker-to-engine events.
- Transport is pluggable. The implemented local transport is stdio JSON Lines; future adapters can use HTTP, gRPC, queues, or cloud-function invocation.

## Task

```ts
interface WorkerTask {
  taskId: string;
  runId?: string;
  nodeId?: string;
  path?: string[];
  attempt?: number;
  mode?: 'value' | 'batch' | 'stream';
  runtime: { kind: string; requires?: string[] };
  config: Record<string, unknown>;
  inputs: unknown[];
  timeoutMs?: number;
  idempotencyKey?: string;
}
```

- `config` contains no secrets and no runtime state.
- `runtime.kind` selects the adapter inside the worker host.
- `timeoutMs` is enforced by the client (`runWorkerTask`) by killing the worker process. The default is 30 seconds if neither the task nor caller supplies one.
- `idempotencyKey` is passed to the worker; the HTTP adapter sends it as `Idempotency-Key` when absent.
- A future worker receives a scoped state lease and secret references; those are not wired into task assignment yet.

## Messages

### Implemented

| Direction | Type | Payload | Notes |
| --- | --- | --- | --- |
| engine -> worker | `task.assign` | `WorkerTask` | One per task. Local client writes one line and keeps stdin open until the task settles. |
| worker -> engine | `task.started` | `{ at }` | Emitted before adapter dispatch. |
| worker -> engine | `task.log` | `{ level?, message, fields? }` | Worker runtime console output is captured as log entries; logs are redacted by convention, not automatically. |
| worker -> engine | `task.completed` | `{ outputs?: Record<string, unknown>, metrics?: Record<string, number> }` | Terminal success. `outputs.out` is the default output port value. |
| worker -> engine | `task.failed` | `{ error: { code, message, retryable?, line? } }` | Terminal failure. |
| worker -> engine | `task.cancelled` | `{ error? }` | Accepted by the client if a worker sends it; local cancellation currently kills the process instead. |

### Target (not implemented yet)

- `task.cancel` / cancellation acknowledgement over a live session.
- `task.progress` / `task.metric` as separate events (metrics currently travel in `task.completed`).
- `task.checkpoint` / `checkpoint.ack` with `stateOps`.
- `task.credit` flow control for streaming output.
- `task.heartbeat` lease renewal for long-lived tasks.
- Worker registration/discovery: `worker.hello`, `worker.registered`, `worker.heartbeat`, `worker.drain`.
- Persistent worker sessions and worker pools.

## Local process client

`runWorkerTask(task, options)` in `engine/worker.ts`:

1. Validates `taskId`, `runtime.kind`, `config` (object), `inputs` (array), and `timeoutMs` (positive finite). Invalid input rejects with `Fault('worker.invalid', ...)`.
2. Resolves `options.timeoutMs ?? task.timeoutMs ?? 30000`.
3. If `options.signal` is already aborted, resolves immediately as `cancelled` with `run.cancelled`.
4. Spawns `node engine/worker-host.mjs` with piped stdio.
5. Writes one `task.assign` envelope.
6. Parses JSONL from stdout, ignores lines for other tasks/protocols, forwards every accepted event to `options.onEvent`, and collects `task.log` entries.
7. Resolves `WorkerResult` and kills the child on the first terminal message, timeout, abort, spawn error, malformed output, or premature exit.

`WorkerResult`:

```ts
interface WorkerResult {
  taskId: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  outputs?: Record<string, unknown>;
  metrics?: Record<string, number>;
  error?: { code: string; message: string; retryable?: boolean; line?: number };
  logs: Array<{ level?: string; message: string; fields?: Record<string, unknown> }>;
}
```

Client mapping:

| Situation | Result |
| --- | --- |
| `task.completed` | `status: succeeded`, outputs/metrics normalized |
| `task.failed` | `status: failed`, error normalized (defaults `worker.failed`) |
| `task.cancelled` | `status: cancelled`, error defaults to `run.cancelled` |
| timeout | `status: failed`, `error.code = exec.timeout`, `retryable: true` |
| `AbortSignal` | `status: cancelled`, `error.code = run.cancelled` |
| spawn error | `status: failed`, `error.code = worker.unavailable` |
| child exits before terminal message / truncated line | `status: failed`, `error.code = worker.crashed` |
| stdout line is not JSON protocol envelope | `status: failed`, `error.code = worker.bad_output` |

## Runtime adapters in `worker-host.mjs`

The local host processes tasks sequentially per process. Console output from adapters is captured as `task.log` events instead of corrupting the JSONL stream.

### `http`

Runs `fetch` for the `httpRequest` connector:

- `config.url`: required `http:`/`https:` URL.
- `config.method`: default `GET`, upper-cased.
- `config.headers`: object; string values sent.
- Body: `config.body` or first text input, sent for non-`GET`/`HEAD`.
- Returns `{ outputs: { out: responseText }, metrics: { http_status: status } }`.
- Error mapping: see [connector.md](connector.md).

### `node`

Runs JavaScript with `inputs` and `config` in scope:

```js
// config.code
console.log('working');
return inputs[0] * 2;
```

- The code is the body of an `async` function receiving `(inputs, config)`. It must `return` a finite number, string, or matrix. `undefined` -> `exec.no_return`; other types -> `exec.bad_value`.
- Thrown errors -> `exec.error`; `line` is parsed from the `<anonymous>:line:col` stack frame when available.
- Compile errors are reported as `exec.error`.
- This is trusted code execution, not a sandbox.

### `python`

Runs Python code that defines `def main(inputs, config): ...`:

```python
# config.code
def main(inputs, config):
    print("working")
    return inputs[0] * 2
```

- Interpreter: `config.python` if given, else `WORK_GRAPH_PYTHON`, else `python` on Windows / `python3` elsewhere.
- The wrapper reads `{ code, inputs, config }` as JSON on stdin, executes the module in `exec` mode, calls `main(inputs, config)`, and prints a single JSON result on stdout.
- The returned JSON value must be a finite number, string, or matrix. `None`, booleans, objects -> `exec.bad_value`.
- User `print` output is redirected to stderr and captured as `task.log` at info level.
- Exceptions -> `exec.error`; line is the last user-code line from the traceback when available.
- The child process is killed on `task.timeoutMs`; launch failure -> `runtime.unavailable`.
- This is trusted local code, not a sandbox.

### `cli`

Runs an argv command without a shell:

```json
{ "command": "node", "args": ["script.js"], "cwd": "/optional", "env": { "KEY": "value" } }
```

- `command` is a non-empty string or a non-empty string array (first item is the executable, the rest are prepended to `args`).
- `args` is an optional string array; values are passed directly to `execFile` (no shell interpolation).
- `cwd` is optional; `env` merges string values over `process.env`.
- Timeout comes from `task.timeoutMs` (default 30 s); killed timeout -> `exec.timeout`; non-zero exit/launch failure -> `exec.error`.
- Returns the stdout string with one trailing newline removed as `outputs.out`.
- Output is limited to 10 MiB by the local host.

### Not implemented runtime adapters

- `container` (Docker/Podman/Kubernetes)
- `function` (cloud functions)
- Worker profile matching by `requires` / labels / secret scopes

Those currently return `runtime.unsupported` from the local host. See [connector.md](connector.md) for how connectors use workers.

## Security and limits

- One child process per task, trusted local execution; no sandbox, user isolation, CPU/memory limits, or network policy yet.
- Timeout/abort kills the worker process; a CLI child process spawned by `execFile` is handled by `execFile`'s own timeout/kill behavior.
- No persistent worker reuse, pool, or concurrency limit. Each connector task pays process startup cost.
- No secret injection or redaction; do not store credentials in task `config` or logs.
- No checkpointing or resume inside a task; a timeout/failed task is reported, not resumed.

## Error codes

| Code | Meaning |
| --- | --- |
| `worker.invalid` | Invalid task or option passed to the worker client. |
| `worker.unavailable` | Worker process could not be spawned. |
| `worker.crashed` | Process exited before sending a terminal event. |
| `worker.bad_output` | Non-protocol output from the worker. |
| `worker.failed` | Worker sent `task.failed` without an error code. |
| `exec.timeout` | Task exceeded its timeout and was killed. |
| `run.cancelled` | Task was aborted by cancellation. |
| `runtime.unsupported` | Worker host does not implement the requested runtime kind. |
| `runtime.unavailable` | Required interpreter/executable (for example Python) could not be started. |
| `exec.no_return` / `exec.bad_value` / `exec.error` | Node/Python adapter result/code errors. |
| `connector.config` / `connector.network` / `connector.http_status` / `connector.rate_limited` / `connector.bad_output` | Connector runtime errors (see [connector.md](connector.md)). |
