import type { ComponentType } from 'react';
import type { NodeProps } from '@xyflow/react';
import { NODE_COMPONENTS as CELLULAR_AUTOMATON_ART } from './cellular-automaton-art/nodes';
import { NODE_COMPONENTS as GEO_WORKFLOW } from './geo-workflow/nodes';
import { NODE_COMPONENTS as LLM_BENCHMARK } from './llm-benchmark/nodes';
import { NODE_COMPONENTS as MATRIX_NETWORK } from './matrix-network/nodes';
import { NODE_COMPONENTS as MNIST } from './mnist/nodes';
import { NODE_COMPONENTS as NEURAL_NETWORK } from './neural-network/nodes';

// The canvas components of each use case's kinds, by the name of its folder under examples/. The backend reads the
// same folders for the kinds themselves (kinds.ts); this file is the browser side.
export const USECASE_COMPONENTS: Record<string, Record<string, ComponentType<NodeProps>>> = {
  'cellular-automaton-art': CELLULAR_AUTOMATON_ART,
  'geo-workflow': GEO_WORKFLOW,
  'llm-benchmark': LLM_BENCHMARK,
  'matrix-network': MATRIX_NETWORK,
  mnist: MNIST,
  'neural-network': NEURAL_NETWORK,
};
