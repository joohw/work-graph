# work-graph

A minimalist web app for visualizing and editing data flow graphs, built on [React Flow](https://reactflow.dev).

## Getting Started

```bash
npm install
npm run server
npm run dev
```

Open the URL printed by Vite. The calculation backend (`npm run server`) runs in its own terminal and must be running for Play to work.

## Handwritten digit weights

The MNIST example reads `weights/mnist-mlp.json`. The file is generated on your machine and is not committed. From the repository root, install PyTorch and torchvision, then run the training script once:

```
pip install torch torchvision
python scripts/train_mnist.py
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm run server` | Start the local calculation backend on port 55554 |
| `npm run geo-mock` | Start the deterministic OpenAI-compatible mock for `examples/geo-workflow` on port 8790 |
| `npm run check` | Type check |
| `npm run build` | Type check and build for production |
| `npm run preview` | Serve the production build locally |

## Docs

- [AGENTS.md](AGENTS.md): project conventions
- [docs/DESIGN.md](docs/DESIGN.md): design notes

## License

[MIT](LICENSE)
