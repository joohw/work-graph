import type { Edge, Node } from '@xyflow/react';
import { kindOf, type KindSpec } from '../../engine/registry';
import type { PortType } from '../../engine/types';
import { trimFloat, type CalcValue } from './calc';
import { getLocale, translate, type Locale } from '../i18n';
import { nodeDisplayTitle } from '../i18n/kinds';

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

export function formatPortValue(value: CalcValue, locale: Locale = getLocale()): PortHoverValue | undefined {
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
      summary: translate('calc.linesChars', { lines: lines.length, chars: value.length }, locale),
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
    summary: translate('calc.matrix', { rows, cols }, locale),
    detail: rows > 4 ? `${previewRows}\n…` : previewRows,
  };
}

export function nodeDisplayLabel(
  node: Pick<Node, 'id' | 'type' | 'data'> | undefined,
  kinds: readonly KindSpec[],
  locale: Locale = getLocale(),
): string {
  if (!node) return translate('calc.unknownNode', undefined, locale);
  return nodeDisplayTitle(
    kindOf(kinds, node.type),
    (node.data ?? {}) as Record<string, unknown>,
    node.type ?? node.id,
    locale,
  );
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
  locale?: Locale;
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
    locale = getLocale(),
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
      const dstName = nodeDisplayLabel(dst, kinds, locale);
      const dstPort = e.targetHandle ?? 'in';
      return `${dstName} (${dstPort})`;
    });
    const valKey = portKey ? `${nodeId}:${portKey}` : nodeId;
    const rawValue = valKey in values ? values[valKey] : values[nodeId];
    return {
      direction,
      directionText: translate('calc.output', undefined, locale),
      portLabel: resolvedLabel,
      portType,
      connected: outgoing.length > 0,
      peers,
      value: formatPortValue(rawValue, locale),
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
    const srcName = nodeDisplayLabel(src, kinds, locale);
    const srcPort = e.sourceHandle ?? 'out';
    return `${srcName} (${srcPort})`;
  });
  const first = incoming[0];
  const rawValue = first ? resolveSourceValue(values, first.source, first.sourceHandle) : undefined;
  const upstreamError = first ? errors[first.source] : undefined;

  return {
    direction,
    directionText: translate('calc.input', undefined, locale),
    portLabel: resolvedLabel,
    portType,
    connected: incoming.length > 0,
    peers,
    value: formatPortValue(rawValue, locale),
    ...(upstreamError !== undefined ? { error: upstreamError } : {}),
  };
}
