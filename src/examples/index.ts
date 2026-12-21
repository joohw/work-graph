import matrixNetwork from './matrix-network.wg.json';
import mnistNetwork from './mnist-network.wg.json';
import neuralNetwork from './neural-network.wg.json';

// Example documents shipped with the app. Each is a saved work-graph file, loaded through the same check as an import.
export const EXAMPLES: { label: string; document: unknown }[] = [
  { label: '神经网络', document: neuralNetwork },
  { label: '多层矩阵网络', document: matrixNetwork },
  { label: '手写数字（MNIST）', document: mnistNetwork },
];
