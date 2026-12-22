# work-graph Protocol

Status: draft v0, not shipped. Nothing here is a compatibility promise until the first release.

This directory defines the contract between the graph engine and any client: the browser view, the command line, tests, or another implementation. It describes behaviour, not code, so the engine can be written in TypeScript now and reimplemented later. Any implementation that passes the cases in [conformance/](conformance/README.md) is correct.

## Architecture (MVC)

| Role | Location | Responsibility |
| --- | --- | --- |
| Model | `engine/` | Graph document, ports and types, blocks (cluster, module reference), run lifecycle, project files, plugins. No HTTP, no React. |
| Controller | `engine/` command handling; `server/` is the HTTP adapter | Turns commands into model operations and model changes into events. The command line is also a controller. |
| View | `src/` | Canvas, menus, dialogs. Sends commands and renders model state. Holds no graph semantics. |

Rules:

- The engine is the single source of truth for the document. The view keeps a copy only to render it.
- The view may import pure functions from `engine/` to give instant hints, for example whether a connection looks valid. The engine re-checks every command, so a hint is never authoritative.
- `engine/` never imports `src/` or `server/`.
- `protocol/` contains no code. The engine, server and view must agree with it.

## Files

- [model.md](model.md): document, nodes, edges, types, ports, connection rules, blocks.
- [commands.md](commands.md): commands, transport, results and error codes.
- [events.md](events.md): events from the engine to clients.
- [lifecycle.md](lifecycle.md): run states, stepping, error tracing.
- [state.md](state.md): state scopes, leases, stateOps, checkpoints.
- [flow.md](flow.md): envelopes, artifact refs, channels, backpressure.
- [connector.md](connector.md): connector kind metadata, `httpRequest`, connector runtime contract.
- [worker.md](worker.md): `wg-worker/0`, local process worker, http/node/cli adapters.
- [conformance/](conformance/README.md): cases every implementation must pass.

## Versioning

- A document's `format` and `version` identify its file format. Before the first release the format may change in place and `version` stays `1`, as AGENTS.md allows.
- Protocol changes are made in this directory first, then in code, in the same commit series.
