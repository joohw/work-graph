# Cellular Automaton Art (Voter Model)

Adapted from the marimo gallery notebook [`cellular-automaton-art.py`](https://github.com/marimo-team/gallery-examples/blob/main/notebooks/math/cellular-automaton-art.py), inspired by generative artwork by Simone Conradi.

## Graph Flow

```text
caVoter (seed, nStates, gridSize, steps, blockSize)
   ├──[base]──────────────────────────────┐
   └──[in]──> caSmooth (radius) ──> caBlur (sigma) ──[overlay]──> caRender (palette, alpha) ──> preview (HTML)
```

- **Voter 自动机 (`caVoter`)**: Simulates a 2D periodic Moore-neighborhood voter model and outputs an integer state `matrix`.
- **众数平滑 (`caSmooth`)**: Wrap-around `(2r + 1) × (2r + 1)` mode filter that smooths noisy boundaries into painterly blobs.
- **高斯柔化 (`caBlur`)**: Per-state periodic Gaussian filter followed by `argmax` re-quantization.
- **调色板渲染 (`caRender`)**: Maps states to one of the five palettes (`Blue-Cream-Red`, `Viridis`, `Twilight`, `Ocean-Earth`, `Neon`), composites `base` and `overlay` with `alpha`, and outputs an embedded PNG inside HTML for the `preview` node.
