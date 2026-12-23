import type { Edge, Node } from '@xyflow/react';
import { kindOf, type KindSpec } from '../../engine/registry';
import type { PortType } from '../../engine/types';
import { trimFloat, type CalcValue } from './calc';

export interface PortHoverValue {
  summary: string;
  detail?: string;
}

export interface PortHoverInfo {
  direction: 'in' | 'out';
  directionText: string;
  portLabel: string;
  portType: PortType;
  connected: boolean;
  peers: string[];
  value?: PortHoverValue;
  error?: string;
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}…`;
}

export function formatPortValue(value: CalcValue): PortHoverValue | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') {
    return { summary: String(trimFloat(value)) };
  }
  if (typeof value === 'string') {
    const lines = value.split(/\r?\n/);
    if (lines.length === 1 && value.length <= 48) {
      return { summary: value };
    }
    return {
      summary: `${lines.length} 行，${value.length} 字符`,
      detail: truncate(value, 600),
    };
  }
  const rows = value.length;
  const cols = value[0]?.length ?? 0;
  const previewRows = value
    .slice(0, 4)
    .map((row) => `[${row.slice(0, 6).map((n) => trimFloat(n)).join(', ')}${row.length > 6 ? ', …' : ''}]`)
    .join('\n');
  return {
    summary: `${rows} × ${cols} 矩阵`,
    detail: rows > 4 ? `${previewRows}\n…` : previewRows,
  };
}

export function nodeDisplayLabel(node: Pick<Node, 'id' | 'type' | 'data'> | undefined, kinds: readonly KindSpec[]): string {
  if (!node) return '未知节点';
  const label = typeof node.data?.label === 'string' && node.data.label.trim() ? node.data.label.trim() : undefined;
  return label ?? kindOf(kinds, node.type)?.label ?? node.type ?? node.id;
}

export function resolveSourceValue(
  values: Record<string, CalcValue>,
  sourceId: string,
  sourceHandle?: string | null,
): CalcValue {
  if (sourceHandle && sourceHandle.startsWith('out-')) {
    const key = `${sourceId}:${sourceHandle.slice(4)}`;
    if (key in values) return values[key];
  } else if (sourceHandle && sourceHandle !== 'out') {
    const key = `${sourceId}:${sourceHandle}`;
    if (key in values) return values[key];
  }
  return values[sourceId];
}

export function buildPortHoverInfo(params: {
  nodeId: string;
  direction: 'in' | 'out';
  handleId?: string;
  portLabel?: string;
  portKey?: string;
  portType?: PortType;
  nodes: readonly Node[];
  edges: readonly Edge[];
  kinds: readonly KindSpec[];
  values: Record<string, CalcValue>;
  errors: Record<string, string>;
}): PortHoverInfo {
  const {
    nodeId,
    direction,
    handleId,
    portLabel,
    portKey,
    portType = 'any',
    nodes,
    edges,
    kinds,
    values,
    errors,
  } = params;

  const resolvedHandle = handleId ?? (direction === 'in' ? 'in' : 'out');
  const resolvedLabel = portLabel ?? resolvedHandle;
  const nodeById = new Map(nodes.map((n) => [n.id, n] as const));

  if (direction === 'out') {
    const outgoing = edges.filter((e) => {
      if (e.source !== nodeId) return false;
      if (handleId) return e.sourceHandle === handleId || (!e.sourceHandle && handleId === 'out');
      return !e.sourceHandle || e.sourceHandle === 'out';
    });
    const peers = outgoing.map((e) => {
      const dst = nodeById.get(e.target);
      const dstName = nodeDisplayLabel(dst, kinds);
      const dstPort = e.targetHandle ?? 'in';
      return `${dstName} (${dstPort})`;
    });
    const valKey = portKey ? `${nodeId}:${portKey}` : nodeId;
    const rawValue = valKey in values ? values[valKey] : values[nodeId];
    return {
      direction,
      directionText: '输出',
      portLabel: resolvedLabel,
      portType,
      connected: outgoing.length > 0,
      peers,
      value: formatPortValue(rawValue),
      ...(errors[nodeId] !== undefined ? { error: errors[nodeId] } : {}),
    };
  }

  const incoming = edges.filter((e) => {
    if (e.target !== nodeId) return false;
    if (handleId) return e.targetHandle === handleId || (!e.targetHandle && handleId === 'in');
    return !e.targetHandle || e.targetHandle === 'in';
  });
  const peers = incoming.map((e) => {
    const src = nodeById.get(e.source);
    const srcName = nodeDisplayLabel(src, kinds);
    const srcPort = e.sourceHandle ?? 'out';
    return `${srcName} (${srcPort})`;
  });
  const first = incoming[0];
  const rawValue = first ? resolveSourceValue(values, first.source, first.sourceHandle) : undefined;
  const upstreamError = first ? errors[first.source] : undefined;

  return {
    direction,
    directionText: '输入',
    portLabel: resolvedLabel,
    portType,
    connected: incoming.length > 0,
    peers,
    value: formatPortValue(rawValue),
    ...(upstreamError !== undefined ? { error: upstreamError } : {}),
  };
}
