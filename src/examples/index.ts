// Example projects shipped with the app: folders under examples/ at the repository root. Each folder's main.wg.json is
// the entry, and the backend resolves the folder name to its path, so opening an example is opening a project folder.
export const EXAMPLES: { folder: string; label: string }[] = [
  { folder: 'cellular-automaton-art', label: '元胞自动机艺术' },
  { folder: 'geo-workflow', label: 'GEO 可见度审计' },
  { folder: 'llm-benchmark', label: '大模型基准评测' },
  { folder: 'neural-network', label: '神经网络' },
  { folder: 'matrix-network', label: '多层矩阵网络' },
  { folder: 'mnist', label: '手写数字（MNIST）' },
];
