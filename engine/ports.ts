import { resolveBlock, type Block } from './blocks';
import { kindOf, portTypeOf, type KindSpec } from './registry';
import { Fault, type EdgeRecord, type GraphRecord, type Host, type NodeRecord, type PortType } from './types';

// A port as an edge names it (`handle`) and as run results name it (`key`).
export interface PortSpec {
  handle: string;
  key: string;
  type: PortType;
}

export interface NodePorts {
  inputs: PortSpec[];
  // Type of the numbered inputs `in-0`, `in-1`, ... when the kind has them.
  variadic?: PortType;
  outputs: PortSpec[];
}

// What a node offers to wires, and the fault that stops it from running, if any.
export interface Shape {
  ports: NodePorts;
  block?: Block;
  fault?: Fault;
}

export type Input = { kind: 'fixed'; port: PortSpec } | { kind: 'numbered'; type: PortType; index: number };

export interface Candidate {
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
  replace?: boolean;
}

// Handle id shared by a note's right output and the note target anchor on every other node.
export const NOTE_HANDLE = 'note';

export function shapeOf(node: NodeRecord, host: Host, modules: readonly string[]): Shape {
  const kind = kindOf(host.kinds, node.type);
  if (!kind) {
    return { ports: { inputs: [], outputs: [] }, fault: new Fault('node.unknown_kind', `未知的节点类型：${node.type ?? ''}`) };
  }
  const data = node.data ?? {};
  switch (kind.role) {
    case 'boundaryIn':
      return { ports: { inputs: [], outputs: [{ handle: 'out', key: 'out', type: portTypeOf(data) }] } };
    case 'boundaryOut':
      return { ports: { inputs: [{ handle: 'in', key: 'in', type: portTypeOf(data) }], outputs: [] } };
    case 'load':
      return {
        ports: {
          inputs: [],
          outputs: loadKeys(data).map(({ id }): PortSpec => ({ handle: id, key: id, type: 'matrix' })),
        },
      };
    case 'block': {
      const block = resolveBlock(node, host, modules);
      if (block instanceof Fault) return { ports: { inputs: [], outputs: [] }, fault: block };
      return { ports: blockPorts(block.graph, host.kinds), block };
    }
    case 'note':
    case 'testInput':
      return { ports: { inputs: [], outputs: [] } };
    default:
      return {
        ports: {
          inputs: kind.inputs.map((p): PortSpec => ({ handle: p.id, key: p.id, type: p.type })),
          variadic: kind.variadic,
          outputs: kind.output ? [{ handle: 'out', key: 'out', type: kind.output }] : [],
        },
      };
  }
}

// The keys a load node exposes: one output port per key, in the order they are listed.
export function loadKeys(data: Record<string, unknown>): Array<{ id: string; key: string }> {
  const keys: unknown[] = Array.isArray(data.keys) ? data.keys : [];
  return keys.filter(
    (k): k is { id: string; key: string } =>
      typeof k === 'object' && k !== null && typeof (k as { id?: unknown }).id === 'string' && typeof (k as { key?: unknown }).key === 'string',
  );
}

// A block's ports are its boundary nodes: each boundaryIn is an input, each boundaryOut an output.
function blockPorts(graph: GraphRecord, kinds: readonly KindSpec[]): NodePorts {
  const inputs: PortSpec[] = [];
  const outputs: PortSpec[] = [];
  for (const node of graph.nodes) {
    const role = kindOf(kinds, node.type)?.role;
    if (role === 'boundaryIn') inputs.push({ handle: `in-${node.id}`, key: node.id, type: portTypeOf(node.data ?? {}) });
    if (role === 'boundaryOut') outputs.push({ handle: `out-${node.id}`, key: node.id, type: portTypeOf(node.data ?? {}) });
  }
  return { inputs, outputs };
}

export function inputOf(ports: NodePorts, handle: string | null | undefined): Input | Fault {
  if (handle == null) {
    if (ports.inputs.length === 1 && ports.variadic === undefined) return { kind: 'fixed', port: ports.inputs[0] };
    return new Fault('port.not_found', '这个节点的输入端口需要指定');
  }
  const port = ports.inputs.find((p) => p.handle === handle);
  if (port) return { kind: 'fixed', port };
  const match = /^in-(0|[1-9]\d*)$/.exec(handle);
  if (match && ports.variadic !== undefined) return { kind: 'numbered', type: ports.variadic, index: Number(match[1]) };
  return new Fault('port.not_found', `没有输入端口：${handle}`);
}

export function outputOf(ports: NodePorts, handle: string | null | undefined): PortSpec | Fault {
  if (handle == null) {
    if (ports.outputs.length === 1) return ports.outputs[0];
    return new Fault('port.not_found', '这个节点的输出端口需要指定');
  }
  return ports.outputs.find((p) => p.handle === handle) ?? new Fault('port.not_found', `没有输出端口：${handle}`);
}

export function typesMatch(from: PortType, to: PortType): boolean {
  return from === to || from === 'any' || to === 'any';
}

// The fault that refuses a new wire, or undefined when the wire may be added.
export function checkConnection(
  graph: GraphRecord,
  candidate: Candidate,
  host: Host,
  modules: readonly string[] = [],
): Fault | undefined {
  const src = graph.nodes.find((n) => n.id === candidate.source);
  const dst = graph.nodes.find((n) => n.id === candidate.target);
  if (!src) return new Fault('node.not_found', `节点不存在：${candidate.source}`);
  if (!dst) return new Fault('node.not_found', `节点不存在：${candidate.target}`);
  if (src.id === dst.id) return new Fault('edge.self', '不能把节点连到它自己');
  const srcRole = kindOf(host.kinds, src.type)?.role;
  const dstRole = kindOf(host.kinds, dst.type)?.role;
  if (dstRole === 'note') return new Fault('port.not_found', '注释节点没有输入端口');
  if (srcRole === 'note') {
    if (candidate.sourceHandle != null && candidate.sourceHandle !== NOTE_HANDLE) {
      return new Fault('port.not_found', `没有输出端口：${candidate.sourceHandle}`);
    }
    if (candidate.targetHandle != null && candidate.targetHandle !== NOTE_HANDLE) {
      return new Fault('port.not_found', `注释连线不能连到数据端口：${candidate.targetHandle}`);
    }
    if (graph.edges.some((e) => e.source === src.id && e.target === dst.id)) {
      return new Fault('port.occupied', '这条注释已经连到了该节点');
    }
    return undefined;
  }
  const from = shapeOf(src, host, modules);
  const to = shapeOf(dst, host, modules);
  if (from.fault) return from.fault;
  if (to.fault) return to.fault;
  const out = outputOf(from.ports, candidate.sourceHandle);
  if (out instanceof Fault) return out;
  const input = inputOf(to.ports, candidate.targetHandle);
  if (input instanceof Fault) return input;
  if (
    input.kind === 'fixed' &&
    !candidate.replace &&
    graph.edges.some((e) => e.target === dst.id && fixedHandle(to.ports, e.targetHandle) === input.port.handle)
  ) {
    return new Fault('port.occupied', '这个输入已经有一条连线');
  }
  const type = input.kind === 'fixed' ? input.port.type : input.type;
  if (!typesMatch(out.type, type)) return new Fault('port.type_mismatch', `类型不匹配：${out.type} 不能连到 ${type}`);
  if (reaches(graph.edges, dst.id, src.id)) return new Fault('edge.cycle', '这条连线会形成环');
  return undefined;
}

function fixedHandle(ports: NodePorts, handle: string | null | undefined): string | undefined {
  const input = inputOf(ports, handle);
  return input instanceof Fault || input.kind !== 'fixed' ? undefined : input.port.handle;
}

function reaches(edges: EdgeRecord[], from: string, to: string): boolean {
  const seen = new Set([from]);
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === to) return true;
    for (const e of edges) {
      if (e.source === id && !seen.has(e.target)) {
        seen.add(e.target);
        stack.push(e.target);
      }
    }
  }
  return false;
}
