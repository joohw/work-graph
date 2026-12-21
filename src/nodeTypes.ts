import type { NodeTypes } from '@xyflow/react';
import { BoundaryNode } from './BoundaryNode';
import { ClusterNode } from './ClusterNode';
import { BOUNDARY_IN, BOUNDARY_OUT } from './graph/cluster';
import { CALC_ADD, CALC_FORMAT, CALC_NUMBER } from './calc/calc';
import { CalcAddNode, CalcFormatNode, CalcNumberNode } from './calc/CalcNodes';

// One registry shared by the canvas and the cluster dialog.
export const nodeTypes: NodeTypes = {
  cluster: ClusterNode,
  [BOUNDARY_IN]: BoundaryNode,
  [BOUNDARY_OUT]: BoundaryNode,
  [CALC_NUMBER]: CalcNumberNode,
  [CALC_ADD]: CalcAddNode,
  [CALC_FORMAT]: CalcFormatNode,
};
