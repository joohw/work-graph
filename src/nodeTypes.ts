import type { NodeTypes } from '@xyflow/react';
import { BoundaryNode } from './BoundaryNode';
import { ClusterNode } from './ClusterNode';
import { GraphRefNode } from './GraphRefNode';
import { BOUNDARY_IN, BOUNDARY_OUT, CLUSTER } from './graph/boundary';
import { GRAPH_REF } from './graphRef';
import { NOTE, NoteNode } from './NoteNode';
import { PreviewNode } from './PreviewNode';
import { PREVIEW, HTTP_REQUEST } from './calc/calc';
import { CALC_ACTIVATE, CALC_ARGMAX, CALC_DRAW, CALC_LOAD, CALC_TEST_INPUT, CALC_ADD, CALC_DELAY, CALC_EXEC, CALC_FORMAT, CALC_MATADD, CALC_MATMUL, CALC_MATRIX, CALC_NUMBER, CALC_TRANSPOSE } from './calc/calc';
import {
  CalcActivateNode,
  CalcArgmaxNode,
  CalcLoadNode,
  CalcAddNode,
  CalcDrawNode,
  CalcDelayNode,
  CalcExecNode,
  CalcFormatNode,
  CalcHttpRequestNode,
  CalcMatAddNode,
  CalcMatMulNode,
  CalcMatrixNode,
  CalcNumberNode,
  CalcTestInputNode,
  CalcTransposeNode,
} from './calc/CalcNodes';

// One registry for every graph the canvas shows: the top graph and the inside of an open cluster.
export const nodeTypes: NodeTypes = {
  [CLUSTER]: ClusterNode,
  [BOUNDARY_IN]: BoundaryNode,
  [BOUNDARY_OUT]: BoundaryNode,
  [HTTP_REQUEST]: CalcHttpRequestNode,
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
  [CALC_TEST_INPUT]: CalcTestInputNode,
  [NOTE]: NoteNode,
  [PREVIEW]: PreviewNode,
  [GRAPH_REF]: GraphRefNode,
};
