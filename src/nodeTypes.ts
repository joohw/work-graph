import type { NodeTypes } from '@xyflow/react';
import { BoundaryNode } from './BoundaryNode';
import { ClusterNode } from './ClusterNode';
import { GraphRefNode } from './GraphRefNode';
import { BOUNDARY_IN, BOUNDARY_OUT, CLUSTER } from './graph/boundary';
import { GRAPH_REF } from './graphRef';
import { NOTE, NoteNode } from './NoteNode';
import { PreviewNode } from './PreviewNode';
import { UnknownNode } from './UnknownNode';
import { CALC_DELAY, CALC_EXEC, CALC_NUMBER, CALC_TEST_INPUT, CALC_TEXT, PREVIEW } from './calc/calc';
import { CalcDelayNode, CalcExecNode, CalcNumberNode, CalcTestInputNode, CalcTextNode } from './calc/CalcNodes';
import { USECASE_COMPONENTS } from '../examples/components';

// The components of the system kinds, which every project has.
const SYSTEM_NODES: NodeTypes = {
  [CLUSTER]: ClusterNode,
  [BOUNDARY_IN]: BoundaryNode,
  [BOUNDARY_OUT]: BoundaryNode,
  [CALC_NUMBER]: CalcNumberNode,
  [CALC_TEXT]: CalcTextNode,
  [CALC_DELAY]: CalcDelayNode,
  [CALC_EXEC]: CalcExecNode,
  [CALC_TEST_INPUT]: CalcTestInputNode,
  [NOTE]: NoteNode,
  [PREVIEW]: PreviewNode,
  [GRAPH_REF]: GraphRefNode,
};

const byUsecase = new Map<string, NodeTypes>();

// One registry for every graph the canvas shows, for one project: the top graph and the inside of an open cluster.
// The project's use case adds its components. A type the project does not have draws as an unknown node.
export function nodeTypesFor(usecase: string | null): NodeTypes {
  const key = usecase ?? '';
  const cached = byUsecase.get(key);
  if (cached) return cached;
  const components: NodeTypes = { ...SYSTEM_NODES, ...(usecase !== null ? USECASE_COMPONENTS[usecase] : {}) };
  const types = new Proxy(components, {
    get: (target, type) => (typeof type === 'string' && Object.hasOwn(target, type) ? target[type] : UnknownNode),
  });
  byUsecase.set(key, types);
  return types;
}
