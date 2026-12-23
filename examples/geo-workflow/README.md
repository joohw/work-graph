# GEO 可见度审计工作流

一个本地可运行的 **GEO（Generative Engine Optimization，生成式引擎优化）** 工作流：给出一组目标问题，分别向多个回答引擎提问，统计品牌提及、自有域名引用、竞品声量与引用来源，并生成带优先行动建议的 HTML 报告。

> 默认品牌 **FlowPilot**、域名 `flowpilot.example` 和三个竞品都是虚构的离线演示数据；`geo-mock` 返回的是固定的模拟回答，不代表任何真实引擎的回答。

## 流程图

```text
品牌名 ─┐
自有域名 ─┼─> 规范化品牌档案 ────────────────────────────────────┐
竞品列表 ─┘                                                     │
                                                                ▼
引擎列表（每行 显示名|模型ID）── 拆分 ─┬─> [geo-engine 子图 A] ─> r1 r2 r3 ─┐
                                      ├─> [geo-engine 子图 B] ─> r1 r2 r3 ─┼─> GEO 报告 ─> 预览
目标问题（每行一个问题）──────── 拆分 ─┴─> [geo-engine 子图 C] ─> r1 r2 r3 ─┘
```

主图 `main.wg.json` 默认是 **3 个引擎 × 3 个问题 = 9 条回答样本**。三个引擎分支都是同一个可复用子图 `geo-engine.wg.json` 的实例，双击子图节点可以打开它。

子图内部对每个问题：

```text
引擎行 + 问题 ─> 构造请求（geoRequest）─> HTTP POST /v1/chat/completions
                                                    │
引擎行 + 问题 + 品牌档案 + 模型回答 ─> 评估回答（geoEvaluate）─> 回答评估 JSON
```

## 节点包

项目自定义节点位于 `kinds/`，每个都是带测试的独立 kind 包：

| 节点类型 | 作用 |
| --- | --- |
| `geoLines` | 可编辑的多行文本输入（竞品、引擎、问题列表） |
| `geoProfile` | 归一化品牌名、域名（去协议/端口/路径/`www`），清洗并去重竞品 |
| `geoRequest` | 把「引擎行 + 问题」构造成中立的 OpenAI 兼容 `chat/completions` 请求；系统提示词不包含品牌信息，避免诱导回答 |
| `geoEvaluate` | 从 OpenAI 兼容响应（或纯文本）中提取回答与 URL，判定品牌提及、自有域名引用、出现的竞品，输出一条评估 JSON |
| `geoReport` | 汇总所有评估 JSON，计算指标并渲染自包含 HTML 报告 |

`kinds.ts` 中保留了 `httpRequest` 连接器节点；`nodes.tsx` 是它在画布上的编辑组件。

## 指标口径

- **品牌提及率**：出现品牌名或自有域名的回答数 ÷ 回答总数。
- **自有域名引用率**：回答中包含指向自有域名（含子域名）的 `http(s)` 链接的回答数 ÷ 回答总数。
- **GEO 可见度指数（0–100）**：每条回答「提及品牌 70 分 + 引用自有域名 30 分」，再对所有回答取平均。
- **竞品声量份额**：品牌被提及的回答数 ÷ 所有品牌与竞品被提及的回答数之和；同一个回答里出现多个实体分别计数，同一实体的重复出现只计一次。
- **引用来源 Top**：回答中出现的外部域名，按被多少个回答引用计数。
- **优先行动建议**：由本轮结果按固定规则生成——优先处理可见度指数低于 50 的问题、提及但未被引用的样本、外部高引用来源、声量最高的竞品。

提及是词面匹配：ASCII 品牌名按不区分大小写的整词匹配，中文品牌名按子串匹配；`Make` 这类常见英文单词仍可能误命中普通用词，真实使用时请人工抽查回答摘录。引用只识别回答文本或常见 `citations` 字段里的 URL；没有 URL 的域名提及不算引用。

## 本地运行（离线模拟）

在仓库根目录打开三个终端：

```bash
npm run geo-mock   # 本地 OpenAI 兼容模拟引擎，端口 8790
npm run server     # work-graph 计算后端，端口 55554
npm run dev        # 前端，端口 55555
```

然后打开首页的 **GEO 可见度审计** 示例，或直接访问 `http://localhost:55555/examples/geo-workflow`，点击 **播放**。

模拟服务提供：

- `GET /health`：返回服务和默认模型列表；
- `POST /v1/chat/completions`：OpenAI 兼容 chat completions，按模型族（`geo-chatgpt` / `geo-perplexity` / `geo-google`）和问题主题返回固定中文回答与来源 URL。

默认输入下应当得到 9 条回答样本：可见度指数 **60.0**、品牌提及率 **66.7%**、自有域名引用率 **44.4%**、竞品声量份额 **24.0%**。如修改了品牌、竞品或问题，离线模拟不会理解新的场景（未知问题只返回没有品牌和 URL 的通用回答）；请改用真实模型。

## 接真实模型

HTTP 调用节点默认请求 `http://127.0.0.1:8790/v1/chat/completions`。仓库里已有会注入本地密钥的 OpenAI 兼容网关，可让它监听 8790 代替模拟服务：

```powershell
$env:OPENCODE_GATEWAY_PORT = "8790"
npm run opencode-gateway
```

或在 bash 中：

```bash
OPENCODE_GATEWAY_PORT=8790 npm run opencode-gateway
```

然后把主图的 **引擎列表** 改成真实可用的模型，例如三行 `显示名|模型ID`：

```text
模型 A|某个模型ID
模型 B|另一个模型ID
模型 C|第三个模型ID
```

网关和密钥配置见 `examples/llm-benchmark/README.md`。密钥只放在被 git 忽略的 `.env.local` 或环境变量里，不要写进图文件的 headers/body。若使用其他提供商或端点，在每个 `geo-engine.wg.json` 实例的 `call1`/`call2`/`call3` 节点里改 URL、请求头，或使用自己的本地凭证注入网关。

**边界：** 这个工作流通过 OpenAI 兼容的 chat/completions 采样回答，不等于直接接入 ChatGPT、Perplexity、Google AI 摘要的官方搜索 API；普通聊天模型没有联网检索能力时，回答里的“来源”可能只是模型生成的内容。要做正式的 GEO 排名监测，应把 `call*` 换成对应引擎的搜索/回答 API 或带真实检索的网关，扩大问题样本，并对引用 URL 与回答做人工复核。

## 文件

- `main.wg.json` / `main.layout.json`：总流程、输入、三个引擎子图实例、报告与预览。
- `geo-engine.wg.json` / `geo-engine.layout.json`：单引擎 × 三个问题的可复用子图。
- `kinds/`：`geoLines`、`geoProfile`、`geoRequest`、`geoEvaluate`、`geoReport` 的 kind 清单、计算代码和单元测试。
- `kinds.ts` / `nodes.tsx`：用例的 `httpRequest` 连接器定义与画布组件。
- `scripts/geo-mock-server.mjs`：离线模拟引擎（根目录脚本）。
- `engine/test/geo-workflow.test.ts`：运行所有 kind 测试、加载真实项目节点包、对模拟服务跑完整图并断言报告指标与布局。

## 已知限制

- 画布固定为 3 个引擎、3 个问题。要更多样本，可复制引擎子图实例和问题提取节点，并继续接入 `geoReport` 的后续输入端。
- 评估使用词面和 URL 规则，不判断情感、排名位置或回答质量；仅对回答里显式出现的内容计分。
- 报告由 `geoReport` 生成为 HTML 字符串，在 `preview` 节点的沙箱 iframe 中展示；样式与交互的视觉效果请在浏览器中自行确认。
