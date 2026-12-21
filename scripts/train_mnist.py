# Trains a 784-128-10 network on MNIST and writes its weights for the work-graph app.
# Run once from the repository root:  python scripts/train_mnist.py
# Needs PyTorch and torchvision:      pip install torch torchvision
# The app reads weights/mnist-mlp.json. Each matrix is stored as rows, in the orientation the app multiplies by:
# W1 is 784 x 128 and W2 is 128 x 10, so a row vector of pixels times W1 gives the hidden layer.

import json
from pathlib import Path

import torch
from torch import nn
from torchvision import datasets, transforms

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "weights" / "mnist-mlp.json"


def binarize(x: torch.Tensor) -> torch.Tensor:
    # The drawing board outputs only 0 and 1, so training uses the same binary pixels.
    return (x > 0.5).float().view(x.shape[0], -1)


def matrix(t: torch.Tensor) -> list:
    t = t.detach()
    t = t.reshape(-1, t.shape[-1])
    return [[round(v, 6) for v in row] for row in t.tolist()]


def accuracy(model: nn.Module, loader: torch.utils.data.DataLoader) -> float:
    model.eval()
    correct = 0
    total = 0
    with torch.no_grad():
        for x, y in loader:
            correct += (model(binarize(x)).argmax(dim=1) == y).sum().item()
            total += y.numel()
    return correct / total


def main() -> None:
    torch.manual_seed(0)
    tf = transforms.ToTensor()
    train = datasets.MNIST(ROOT / "data", train=True, download=True, transform=tf)
    test = datasets.MNIST(ROOT / "data", train=False, download=True, transform=tf)
    train_loader = torch.utils.data.DataLoader(train, batch_size=128, shuffle=True)
    test_loader = torch.utils.data.DataLoader(test, batch_size=1000)

    model = nn.Sequential(nn.Linear(784, 128), nn.ReLU(), nn.Linear(128, 10))
    optimizer = torch.optim.Adam(model.parameters(), lr=1e-3)
    loss_fn = nn.CrossEntropyLoss()

    for epoch in range(5):
        model.train()
        for x, y in train_loader:
            optimizer.zero_grad()
            loss = loss_fn(model(binarize(x)), y)
            loss.backward()
            optimizer.step()
        print(f"epoch {epoch + 1}: test accuracy {accuracy(model, test_loader):.4f}")

    first, second = model[0], model[2]
    weights = {
        "W1": matrix(first.weight.T),
        "b1": matrix(first.bias),
        "W2": matrix(second.weight.T),
        "b2": matrix(second.bias),
    }
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(weights), encoding="utf-8")
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
