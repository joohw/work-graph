# LLM benchmark workflow example

A comprehensive LLM evaluation workflow: one benchmark prompt → three model calls through a reusable benchmark module → deterministic answer scoring → average and leaderboard.

## Files

- `main.wg.json`: benchmark orchestration and report.
- `main.layout.json`: canvas layout for `main`.
- `model-benchmark.wg.json`: reusable model-call + scoring module (`graphRef`).
- `model-benchmark.layout.json`: canvas layout for the module.

## Flow

```text
评测题目 + 期望答案 + 模型 ID (fast-1 / balanced-1 / reasoning-1)
                 │
                 ├─> 模型基准子图 benchFast      ─> 回答 + 得分 ─┐
                 ├─> 模型基准子图 benchBalanced  ─> 回答 + 得分 ─┼─> 得分合计 -> 平均分 -> 平均分输出
                 └─> 模型基准子图 benchReasoning ─> 回答 + 得分 ─┘
                                                    └─> 模型名 + 得分 -> 排行榜 -> 排行榜输出
```

Inside `model-benchmark.wg.json`:

```text
题目 + 模型 ID -> 构造 OpenAI chat/completions 请求 -> httpRequest 模型调用 -> 提取回答
期望答案 + 提取回答 -> 判分 -> 模型回答 / 得分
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

- `fast-1` -> `391` (exact, 100)
- `balanced-1` -> `17 × 23 = 391，所以最终答案是 391。` (contains, 85)
- `reasoning-1` -> `大约 400` (partial, 0)

Then open the **大模型基准评测** example in the app and press 播放. Expected report:

- average: `61.7`
- leaderboard:
  - `1. fast-1 — 100.0`
  - `2. balanced-1 — 85.0`
  - `3. reasoning-1 — 0.0`

## Use real models

The graph calls one OpenAI-compatible chat-completions endpoint. Change the `url` on the `call` node in `model-benchmark.wg.json` to a local gateway/proxy exposing `/v1/chat/completions`, and map the model IDs in `main.wg.json` (`fast-1`, `balanced-1`, `reasoning-1`) to models exposed by that gateway.

Do not put API keys in graph documents or `headers`. The gateway should inject credentials and forward only the model request/response.

To benchmark more models, duplicate one branch (`model*` source + `bench*` graphRef edges) and update the `leaderboard` node edges plus `modelCount`. To benchmark multiple prompts, create one module instance per prompt/model pair and feed their scores into an aggregator; nested/looping evaluation is not part of the current engine.

## Limits

- This example measures one prompt per model for clarity. It is not a statistical benchmark suite or a judge-model evaluation.
- Latency/token usage from the OpenAI response are not consumed by the current numeric score node; add a `parse`/`calcExec` branch if you want to extract `usage` or `created` data.
- `httpRequest` retries retryable HTTP/network failures (3 attempts, 250 ms base backoff) and sends an idempotency key header; see `protocol/connector.md`.
