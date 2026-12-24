import type { ComponentType } from 'react';
import type { NodeProps, NodeTypes } from '@xyflow/react';
import type { KindSpec } from '../engine/registry';
import { BoundaryNode } from './BoundaryNode';
import { ClusterNode } from './ClusterNode';
import { GraphRefNode } from './GraphRefNode';
import { BOUNDARY_IN, BOUNDARY_OUT, CLUSTER } from './graph/boundary';
import { GRAPH_REF } from './graphRef';
import { withNoteSlot } from './NoteNode';
import { PreviewNode } from './PreviewNode';
import { UnknownNode } from './UnknownNode';
import {
  CALC_DELAY,
  CALC_EXEC,
  CALC_NUMBER,
  CALC_TEST_INPUT,
  CALC_TEXT,
  HTTP_REQUEST,
  PREVIEW,
  TRIGGER_EXIT,
  TRIGGER_TIMER,
  TRIGGER_WEBHOOK,
} from './calc/calc';
import {
  CalcDelayNode,
  CalcExecNode,
  CalcNumberNode,
  CalcTestInputNode,
  CalcTextNode,
  HttpRequestNode,
  TriggerExitNode,
  TriggerTimerNode,
  TriggerWebhookNode,
} from './calc/CalcNodes';
import { DeclarativeNode } from './calc/DeclarativeNode';
import { USECASE_COMPONENTS } from '../examples/components';

const AnnotatedUnknownNode = withNoteSlot(UnknownNode);
const AnnotatedDeclarativeNode = withNoteSlot(DeclarativeNode);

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
  [HTTP_REQUEST]: HttpRequestNode,
  [PREVIEW]: PreviewNode,
  [GRAPH_REF]: GraphRefNode,
  [TRIGGER_TIMER]: TriggerTimerNode,
  [TRIGGER_WEBHOOK]: TriggerWebhookNode,
  [TRIGGER_EXIT]: TriggerExitNode,
};

const byUsecase = new Map<string, NodeTypes>();

// One registry for every graph the canvas shows, for one project: the top graph and the inside of an open cluster.
// Custom React components take precedence, any other known kind renders declaratively via NodeShell, and unknown
// types draw as UnknownNode.
export function nodeTypesFor(
  usecase: string | null,
  kinds: readonly KindSpec[] = [],
  customComponents: Record<string, ComponentType<NodeProps>> = {},
): NodeTypes {
  const hasDynamic = kinds.length > 0 || Object.keys(customComponents).length > 0;
  if (!hasDynamic) {
    const key = usecase ?? '';
    const cached = byUsecase.get(key);
    if (cached) return cached;
  }
  const raw: NodeTypes = {
    ...SYSTEM_NODES,
    ...(usecase !== null ? USECASE_COMPONENTS[usecase] : {}),
    ...customComponents,
  };
  const components: NodeTypes = {};
  for (const [type, Component] of Object.entries(raw)) {
    components[type] = withNoteSlot(Component as ComponentType<NodeProps>);
  }
  for (const kind of kinds) {
    if (!Object.hasOwn(components, kind.type)) {
      components[kind.type] = AnnotatedDeclarativeNode;
    }
  }
  const types = new Proxy(components, {
    get: (target, type) => (typeof type === 'string' && Object.hasOwn(target, type) ? target[type] : AnnotatedUnknownNode),
  });
  if (!hasDynamic) byUsecase.set(usecase ?? '', types);
  return types;
}
