# GEO Visibility Audit Workflow

A locally runnable **GEO (Generative Engine Optimization)** workflow: given a set of target questions, ask multiple answer engines each question, count brand mentions, owned-domain citations, competitor share of voice and cited sources, and generate an HTML report with prioritized action items.

> The default brand **FlowPilot**, domain `flowpilot.example` and three competitors are fictional offline demo data; `geo-mock` returns fixed mock answers, not answers from any real engine.

## Graph

```text
Brand name ──┐
Owned domain ─┼─> Normalized brand profile ───────────────────────────────┐
Competitors ──┘                                                           │
                                                                          ▼
Engines (one display name|model ID per line) ── split ─┬─> [geo-engine subgraph A] ─> r1 r2 r3 ─┐
                                                       ├─> [geo-engine subgraph B] ─> r1 r2 r3 ─┼─> GEO report ─> Preview
Target queries (one per line) ───────────────── split ─┴─> [geo-engine subgraph C] ─> r1 r2 r3 ─┘
```

The main graph `main.wg.json` defaults to **3 engines × 3 questions = 9 answer samples**. All three engine branches are instances of the same reusable subgraph `geo-engine.wg.json`; double-click a subgraph node to open it.

Inside the subgraph, for each question:

```text
Engine line + question ─> Build request (geoRequest) ─> HTTP POST /v1/chat/completions
                                                          │
Engine line + question + brand profile + model answer ─> Evaluate answer (geoEvaluate) ─> answer evaluation JSON
```

## Kind packages

Project-defined kinds live in `kinds/`; each is a standalone kind package with tests:

| Node type | Purpose |
| --- | --- |
| `geoLines` | Editable multiline text input (competitor, engine and query lists) |
| `geoProfile` | Normalizes the brand name and domain (strips protocol/port/path/`www`), cleans and deduplicates competitors |
| `geoRequest` | Builds a neutral OpenAI-compatible `chat/completions` request from an engine line and a question; the system prompt contains no brand information so it does not lead the answer |
| `geoEvaluate` | Extracts the answer and URLs from an OpenAI-compatible response (or plain text), detects brand mentions, owned-domain citations and competitors, and outputs an evaluation JSON |
| `geoReport` | Summarizes all evaluation JSON, computes metrics and renders a self-contained HTML report |

`kinds.ts` keeps the `httpRequest` connector node; `nodes.tsx` is its canvas editing component.

## Metric definitions

- **Brand mention rate**: answers that contain the brand name or owned domain ÷ total answers.
- **Owned-domain citation rate**: answers that contain an `http(s)` link to the owned domain (including subdomains) ÷ total answers.
- **GEO visibility index (0–100)**: for each answer "mentioning the brand 70 points + citing the owned domain 30 points", averaged over all answers.
- **Competitor share of voice**: answers mentioning the brand ÷ answers mentioning any brand or competitor; multiple entities in one answer count separately, repeated mentions of one entity count once.
- **Top cited sources**: external domains appearing in answers, counted by how many answers cite them.
- **Priority action items**: fixed rules over this round's results — prioritize questions with a visibility index below 50, mention-but-not-cited samples, the most cited external sources and the highest-voice competitor.

Mentions are lexical: ASCII brand names match as case-insensitive whole words, Chinese brand names as substrings; common English words such as `Make` can still hit ordinary usage, so spot-check answer excerpts manually in real use. Citations only recognize URLs in the answer text or common `citations` fields; a domain mention without a URL does not count as a citation.

## Run locally (offline mock)

Open three terminals at the repository root:

```bash
npm run geo-mock   # Local OpenAI-compatible mock engine, port 8790
npm run server     # work-graph calculation backend, port 55554
npm run dev        # Frontend, port 55555
```

Then open the **GEO Visibility Audit** example from the home page, or go directly to `http://localhost:55555/examples/geo-workflow`, and click **Play**.

The mock service provides:

- `GET /health`: returns the service and default model list;
- `POST /v1/chat/completions`: OpenAI-compatible chat completions; returns fixed English answers and source URLs by model family (`geo-chatgpt` / `geo-perplexity` / `geo-google`) and question topic.

With the default input you should get 9 answer samples: visibility index **60.0**, brand mention rate **66.7%**, owned-domain citation rate **44.4%**, competitor share of voice **24.0%**. If you change the brand, competitors or questions, the offline mock will not understand the new scenario (unknown questions return a generic answer without a brand or URL); use a real model instead.

## Use real models

HTTP call nodes request `http://127.0.0.1:8790/v1/chat/completions` by default. The repository already includes an OpenAI-compatible gateway that injects local keys; make it listen on 8790 instead of the mock:

```powershell
$env:OPENCODE_GATEWAY_PORT = "8790"
npm run opencode-gateway
```

Or in bash:

```bash
OPENCODE_GATEWAY_PORT=8790 npm run opencode-gateway
```

Then change the main graph's **Engines** to real available models, for example three lines of `display name|model ID`:

```text
Model A|some-model-id
Model B|another-model-id
Model C|third-model-id
```

See `examples/llm-benchmark/README.md` for gateway and key configuration. Keep keys only in the git-ignored `.env.local` or environment variables; never write them into graph file headers or bodies. When using another provider or endpoint, change the URL and headers in the `call1`/`call2`/`call3` nodes of each `geo-engine.wg.json` instance, or use your own local credential-injecting gateway.

**Limits:** This workflow samples answers through OpenAI-compatible chat/completions; it is not the same as calling the official search APIs of ChatGPT, Perplexity or Google AI Overviews. A plain chat model without web retrieval may produce "sources" that are only model-generated. For formal GEO rank monitoring, switch `call*` to the target engine's search/answer API or a gateway with real retrieval, expand the question sample, and review cited URLs and answers manually.

## Files

- `main.wg.json` / `main.layout.json`: overall flow, inputs, three engine subgraph instances, report and preview.
- `geo-engine.wg.json` / `geo-engine.layout.json`: reusable subgraph for one engine × three questions.
- `kinds/`: kind manifests, compute code and unit tests for `geoLines`, `geoProfile`, `geoRequest`, `geoEvaluate` and `geoReport`.
- `kinds.ts` / `nodes.tsx`: the use case's `httpRequest` connector definition and canvas component.
- `scripts/geo-mock-server.mjs`: offline mock engine (root scripts folder).
- `engine/test/geo-workflow.test.ts`: runs every kind test, loads the real project kind packages, runs the whole graph against the mock service and asserts the report metrics and layout.

## Known limitations

- The canvas is fixed at 3 engines and 3 questions. For more samples, duplicate engine subgraph instances and question extraction nodes and keep wiring them into the following inputs of `geoReport`.
- Evaluation uses lexical and URL rules and does not judge sentiment, ranking position or answer quality; it only scores what explicitly appears in an answer.
- The report is generated by `geoReport` as an HTML string and shown inside the `preview` node's sandboxed iframe; verify styling and interactions visually in a browser yourself.
