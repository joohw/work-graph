# Connectors

A connector is a normal graph node with external effects. In the authoring model it has ports and `data` like any other node; in the runtime it declares capability metadata and delegates execution to a connector runtime.

## Kind metadata

A connector kind has `role: "connector"`, normal input/output ports, and a `connector` metadata object:

```ts
interface ConnectorSpec {
  driver: string;                 // 'http', 'sql', 'mq', 'file', ...
  operation?: string;             // driver-specific operation, e.g. 'request'
  effects: boolean;               // true: external side effects are possible
  idempotency?: 'none' | 'key' | 'natural';
  timeoutMs?: number;
  retry?: {
    maxAttempts: number;
    backoffMs: number;
  };
  secretRefs?: string[];
}
```

Rules:

- `data` holds non-secret node configuration. Secrets must never be written into a document.
- `role: "connector"` kinds are computed by the engine like compute kinds, but their `compute` function calls `Context.runConnector` instead of doing I/O itself.
- `contextFor(host, control?, { connector })` wires a `ConnectorRuntime`; without one, `runConnector` fails with `connector.unavailable`.
- The engine records a connector node result through the normal `node.state` path; a thrown fault fails that node and blocks downstream nodes.

Runtime request:

```ts
interface ConnectorRequest {
  kind: string;
  driver: string;
  operation?: string;
  data: Record<string, unknown>;
  inputs: Value[];
  timeoutMs: number;
  signal?: AbortSignal;
}

interface ConnectorRuntime {
  run(request: ConnectorRequest): Promise<Value>;
}
```

`Context.runConnector` delegates to `ConnectorRuntime.run`. The runtime returns an engine `Value` (finite number, text, or matrix) or throws a `Fault` with a connector error code.

## Implemented connector: `httpRequest`

| Field | Value |
| --- | --- |
| Kind (`type`) | `httpRequest` |
| Role | `connector` |
| Inputs | variadic `text`; no fixed inputs are required |
| Output | `text` (`out`) |
| Driver / operation | `http` / `request` |
| Effects | true |
| Idempotency metadata | `key` |
| Default timeout | 10000 ms (clamped to at least 1 ms) |
| Default retry metadata | 3 attempts, 250 ms backoff (metadata only; automatic retry is not wired yet) |

`defaultData`:

```json
{
  "label": "HTTP 请求",
  "method": "GET",
  "url": "",
  "headers": {},
  "body": "",
  "timeoutMs": 10000
}
```

Execution semantics:

- `url` is required and must parse as `http:` or `https:`.
- `method` defaults to `GET`; upper-cased.
- `headers` is an object whose string values are sent; non-string values are ignored.
- Body: `data.body` if non-empty, otherwise the first text input. The body is sent only for methods other than `GET` and `HEAD`.
- The response body is returned as the text on output `out`; `http_status` is available as a worker metric.
- Runtime: local process worker (`server/connector.ts` -> `engine/worker.ts` -> `engine/worker-host.mjs`). Configuration errors fail before network I/O.

Error mapping:

| Code | When | Retryable |
| --- | --- | --- |
| `connector.config` | Missing/invalid URL, unsupported protocol, invalid CLI/node config | No |
| `connector.network` | `fetch` failed before a response (DNS, connection, socket) | Yes |
| `connector.rate_limited` | HTTP 429 | Yes |
| `connector.http_status` | Other non-2xx HTTP status | Yes for 5xx; no for 4xx |
| `exec.timeout` | Task exceeded `timeoutMs`; worker process killed | Yes |
| `run.cancelled` | Run stopped while the task was executing | No |
| `connector.bad_output` | Worker output is not a number/text/matrix | No |
| `runtime.unsupported` | Worker host does not implement the requested runtime kind | No |
| `connector.unavailable` | Graph run has no `ConnectorRuntime` configured | No |

## Security and current limits

- The local process worker is trusted code, not a sandbox. It runs in the server's environment with normal Node permissions.
- HTTP requests are not SSRF-filtered; only use URLs the local operator trusts. Container/network-isolated workers are target work.
- Secret references and a secret provider are not implemented yet. Do not put credentials in `headers`/`body` in shared documents; use a worker/runtime secret mechanism when added.
- Automatic retry/backoff and idempotency enforcement are metadata only in this step; run-level `retry` re-runs the graph snapshot.
- Connector nodes currently run in value mode. Flow/batch/stream connector lifecycle (`poll`, `ack`, `checkpoint`) is target work.
- The worker process is started per task. Persistent worker pools, concurrency limits, registration, and heartbeats are target work (see [worker.md](worker.md)).
