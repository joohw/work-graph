// Example projects shipped with the app: folders under examples/ at the repository root. Each folder's main.wg.json is
// the entry, and the backend resolves the folder name to its path, so opening an example is opening a project folder.
// The examples themselves are authored in English, so their names and blurbs are not translated.
export const EXAMPLES: { folder: string; label: string; summary: string }[] = [
  {
    folder: 'cellular-automaton-art',
    label: 'Cellular Automaton Art',
    summary: 'Voter-model cellular automaton, mode smoothing, Gaussian softening, and palette-driven generative art',
  },
  {
    folder: 'geo-workflow',
    label: 'GEO Visibility Audit',
    summary: 'Multi-engine answer sampling, brand mention and citation analysis, competitor share, and GEO action items',
  },
  {
    folder: 'llm-benchmark',
    label: 'LLM Benchmark',
    summary: 'Parallel model calls, answer scoring, and leaderboard aggregation (reusing a subgraph)',
  },
  {
    folder: 'neural-network',
    label: 'Neural Network',
    summary: 'A scalar weighting, activation, and formatting dataflow',
  },
  {
    folder: 'matrix-network',
    label: 'Matrix Network',
    summary: 'A multi-layer matrix arithmetic and activation dataflow',
  },
  {
    folder: 'mnist',
    label: 'Handwritten Digits (MNIST)',
    summary: 'A handwriting canvas and two-layer MLP inference',
  },
];
