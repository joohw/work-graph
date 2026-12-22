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
  retry?: { maxAttempts: number; backoffMs: number };
  idempotency?: 'none' | 'key' | 'natural';
}

interface ConnectorRuntime {
  run(request: ConnectorRequest): Promise<Value>;
}
```

`Context.runConnector` delegates to `ConnectorRuntime.run`. The runtime returns an engine `Value` (finite number, text, or matrix) or throws a `Fault` with a connector error code.

## Retry and idempotency

`ProcessConnectorRuntime` applies `ConnectorRequest.retry`:

- `maxAttempts` (default 1) includes the first attempt.
- Only worker errors marked `retryable: true` are retried. Non-retryable errors (for example `connector.config`, HTTP 404) fail on the first attempt.
- Backoff is exponential: `backoffMs * 2^(attempt-1)`, capped at 30 seconds.
- `AbortSignal` during backoff rejects immediately with `run.cancelled`.
- All attempts of one request share a generated `idempotencyKey = idem-...` unless `idempotency: "none"`.
- The HTTP worker sends the key as the `Idempotency-Key` header unless the request already supplies that header (case-insensitive).

Target work still includes secret references, connector pools, and idempotency enforcement on sinks beyond the request header.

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
| Default retry | 3 attempts, 250 ms backoff; wired in `ProcessConnectorRuntime` for retryable errors |
| Idempotency | Generated key shared by all attempts and sent as `Idempotency-Key` when absent |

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
- Retryable responses/errors (HTTP 429, 5xx, network failure, timeout) are retried up to the configured attempts with exponential backoff; each attempt uses the same idempotency key.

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
- Idempotency is a request header contract; sinks/services must honor it. The runtime does not retry non-retryable errors or enforce exactly-once delivery.
- `secretRefs` and `retry` metadata exist on connector kinds. Runtime consumes `retry` through `ConnectorRequest`; `secretRefs` is not consumed yet.
- Connector nodes currently run in value mode. Flow/batch/stream connector lifecycle (`poll`, `ack`, `checkpoint`) and StateStore lease binding are target work.
- The worker process is started per task. Persistent worker pools, concurrency limits, registration, and heartbeats are target work (see [worker.md](worker.md)).
