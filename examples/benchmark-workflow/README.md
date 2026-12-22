# Benchmark workflow example

A self-contained benchmark project using numbers, matrices, exec nodes, a simulated delay, a cluster, and a subgraph module. It runs offline; no HTTP connector or external service is required.

## Files

- `main.wg.json`: main benchmark workflow.
- `main.layout.json`: canvas layout for `main.wg.json`.
- `matrix-benchmark.wg.json`: reusable matrix inference module referenced by `main`.
- `matrix-benchmark.layout.json`: canvas layout for the module.

## Flow

```text
iterations + seed -> JS 算力基准 ----------------------+
                                                       |
X, W, B -> 矩阵推理 (subgraph) -> 矩阵质量分 ----------+-> 加权评分 (cluster) -> format -> 加权总分
                  \-> argmax -> 最大元素下标            |          |
latencyMs -> delay(180ms) -> 延迟得分 -----------------+          |
latencyTarget ---------------------------------------/            |
                                                                 v
                                                    加权总分 (text)
```

- **JS 算力基准** (`computeBench`): runs a fixed-count numeric loop and returns a normalized score `min(100, iterations / elapsedMs / 300)`.
- **矩阵推理** (`matrixBench` subgraph): computes `Y = relu(XW + B)` and transposes it in `matrix-benchmark.wg.json`.
- **矩阵质量分** (`matrixScore`): derives a 0–100 score from the average absolute element of the resulting matrix.
- **最大元素下标** (`matrixBest`): `calcArgmax` over the matrix output.
- **延迟得分** (`latencyScore`): compares the simulated delay (`delay` node, 180 ms) against the 200 ms target; `min(100, target / ms * 80)`.
- **加权评分** (`scoreCluster` cluster): `0.5 * compute + 0.3 * matrix + 0.2 * latency`, clamped to 0–100. Open the cluster to see its inner graph; its internals are hidden when collapsed.
- **Total** (`format`): displays the score with two decimal places and no grouping; output goes to `outReport`.

## Try it

Open the **基准评测工作流** example from the app menu, or open the `examples/benchmark-workflow` project folder. Press 播放 to run the main graph. Values appear per branch and in the collapsed cluster; opening the cluster shows `加权总分` inside it. Double-click the `矩阵推理` subgraph node (or pick `matrix-benchmark.wg.json` from the file menu) to inspect the module.

Reset restores source number nodes to their initial values; matrix nodes can be edited directly to change the input workload.
