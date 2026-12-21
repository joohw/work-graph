import type { NodeTypes } from '@xyflow/react';
import { BoundaryNode } from './BoundaryNode';
import { ClusterNode } from './ClusterNode';
import { BOUNDARY_IN, BOUNDARY_OUT } from './graph/cluster';
import { NOTE, NoteNode } from './NoteNode';
import { CALC_ACTIVATE, CALC_ARGMAX, CALC_DRAW, CALC_LOAD, CALC_ADD, CALC_DELAY, CALC_EXEC, CALC_FORMAT, CALC_MATADD, CALC_MATMUL, CALC_MATRIX, CALC_NUMBER, CALC_TRANSPOSE } from './calc/calc';
import {
  CalcActivateNode,
  CalcArgmaxNode,
  CalcLoadNode,
  CalcAddNode,
  CalcDrawNode,
  CalcDelayNode,
  CalcExecNode,
  CalcFormatNode,
  CalcMatAddNode,
  CalcMatMulNode,
  CalcMatrixNode,
  CalcNumberNode,
  CalcTransposeNode,
} from './calc/CalcNodes';

// One registry shared by the canvas and the cluster dialog.
export const nodeTypes: NodeTypes = {
  cluster: ClusterNode,
  [BOUNDARY_IN]: BoundaryNode,
  [BOUNDARY_OUT]: BoundaryNode,
  [CALC_NUMBER]: CalcNumberNode,
  [CALC_ADD]: CalcAddNode,
  [CALC_FORMAT]: CalcFormatNode,
  [CALC_DELAY]: CalcDelayNode,
  [CALC_EXEC]: CalcExecNode,
  [CALC_MATRIX]: CalcMatrixNode,
  [CALC_TRANSPOSE]: CalcTransposeNode,
  [CALC_MATMUL]: CalcMatMulNode,
  [CALC_MATADD]: CalcMatAddNode,
  [CALC_ACTIVATE]: CalcActivateNode,
  [CALC_DRAW]: CalcDrawNode,
  [CALC_LOAD]: CalcLoadNode,
  [CALC_ARGMAX]: CalcArgmaxNode,
  [NOTE]: NoteNode,
};
