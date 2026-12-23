# LLM benchmark workflow example

A comprehensive LLM evaluation workflow: one benchmark prompt → three model calls through a reusable benchmark module → deterministic answer scoring → average and leaderboard.

## Files

- `main.wg.json`: benchmark orchestration and report.
- `main.layout.json`: canvas layout for `main`.
- `model-benchmark.wg.json`: reusable model-call + scoring module (`graphRef`).
- `model-benchmark.layout.json`: canvas layout for the module.

## Flow

```text
Benchmark prompt + Expected answer + Model ID (deepseek-v4.1-flash / glm-5.3 / kimi-k3)
                 │
                 ├─> Model benchmark subgraph benchFast      ─> answer + score ─┐
                 ├─> Model benchmark subgraph benchBalanced  ─> answer + score ─┼─> Summary & Leaderboard (Code, outputs HTML) -> Preview (HTML)
                 └─> Model benchmark subgraph benchReasoning ─> answer + score ─┘
```

The prompt, expected answer and model IDs are text input nodes (`calcText`): edit them directly on the canvas, and Reset restores each to its initial value. Each `bench*` node is a `graphRef` instance of `model-benchmark.wg.json`, so all three models share one module definition.

`leaderboard` is a single Code node (`calcExec`) that receives (model, score) pairs, computes the average and ranking, and returns HTML:

```html
<h3>LLM Benchmark</h3>
<p><strong>Average score: </strong>61.7</p>
<table>...</table>
```

`previewReport` is a `preview` node (format HTML). It is the display end of the graph; no boundary/out node is needed.

Inside `model-benchmark.wg.json`:

```text
Prompt + Model ID -> Build OpenAI chat/completions request -> httpRequest Model call -> Extract answer
Expected answer + Extracted answer -> Score -> Model answer / Score (two outputs)
```

Scoring heuristic (in the `score` node):

- normalized exact match: 100
- normalized answer contains the expected answer (or vice versa): 85
- otherwise: 70 × character coverage ratio
- empty answer: 0

## Run it offline

Start the local OpenAI-compatible mock server first:

```bash
npm run llm-benchmark-server
```

It listens on `http://127.0.0.1:8788` and serves:

- `GET /health`
- `POST /v1/chat/completions`

Mock model answers:

- `deepseek-v4.1-flash` -> `391` (exact, 100)
- `glm-5.3` -> `17 × 23 = 391, so the final answer is 391.` (contains, 85)
- `kimi-k3` -> `About 400` (partial, 0)

Then open the **LLM Benchmark** example in the app and press Play. Expected report (rendered inside the `Benchmark report` preview node):

- average: `61.7`
- table rows:
  - `1 | deepseek-v4.1-flash | 100.0`
  - `2 | glm-5.3 | 85.0`
  - `3 | kimi-k3 | 0.0`

## Use real models with an OpenCode key

Put the key in the project-root `.env.local` (ignored by git) or export it in the shell:

```bash
OPENCODE_API_KEY=oc_sk_...
OPENCODE_BASE_URL=https://opencode.ai/inference/go/openai/v1   # Go / Go Plus subscription
# or https://opencode.ai/inference/openai/v1 for pay-as-you-go balance
```

Then start the local credential-injecting gateway instead of the mock server:

```bash
npm run opencode-gateway
```

The gateway listens on `http://127.0.0.1:8788` by default and forwards `POST /v1/chat/completions` to `${OPENCODE_BASE_URL}/chat/completions` with:

- `Authorization: Bearer <OPENCODE_API_KEY>`
- `x-opencode-session: <stable session id>` (from `OPENCODE_SESSION_ID`, or generated once per gateway process)
- `User-Agent: work-graph-llm-benchmark/0.1`

It never logs the key or writes it into graph documents. Optional env vars:

- `OPENCODE_BASE_URL` — upstream OpenAI-compatible base (default pay-as-you-go `https://opencode.ai/inference/openai/v1`; Go subscription uses `https://opencode.ai/inference/go/openai/v1`)
- `OPENCODE_GATEWAY_PORT` — local port (default `8788`)
- `OPENCODE_SESSION_ID` — stable session header value; defaults to a generated `work-graph-...` per gateway run

The example models are `deepseek-v4.1-flash`, `glm-5.3`, and `kimi-k3`; all three are available on the OpenCode Go chat-completions endpoint. Change the model text nodes in `main.wg.json` to evaluate any other OpenCode chat model. Edit the prompt/expected nodes to benchmark other tasks.

Note: on a simple arithmetic task the real models may all score 100; the example demonstrates the wiring/scoring flow. Change the prompt/expected pair or add more tasks to get a more discriminating benchmark.

To benchmark more models, duplicate one branch (model text node + `bench*` graphRef + two wires into `leaderboard`) and keep feeding (model, score) pairs in order: the HTML summary computes the average from the number of pairs automatically. To benchmark multiple prompts, create one module instance per prompt/model pair and feed their scores into a summary node; nested/looping evaluation is not part of the current engine.

## Limits

- This example measures one prompt per model for clarity. It is not a statistical benchmark suite or a judge-model evaluation.
- The report node renders an HTML fragment (`h3`, paragraph, table) inside a sandboxed `preview` iframe; scripts are blocked and Markdown/plain-text/HTML modes can be selected on any `preview` node.
- Latency/token usage from the OpenAI response are not consumed by the current numeric score node; add a `parse`/`calcExec` branch if you want to extract `usage` or `created` data.
- `httpRequest` retries retryable HTTP/network failures (3 attempts, 250 ms base backoff) and sends an idempotency key header; see `protocol/connector.md`.
