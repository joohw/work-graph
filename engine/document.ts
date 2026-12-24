import { isGraphRecord } from './blocks';
import { Fault, type EdgeRecord, type GraphRecord, type NodeRecord } from './types';

// The file format. A change to the format bumps the version; a document of any other version is refused.
export const FORMAT_NAME = 'work-graph';
export const FORMAT_VERSION = 1;

function randomIdPart(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') {
    return c.randomUUID().slice(0, 8);
  }
  if (typeof c?.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.floor(Math.random() * 0x1_0000_0000)
    .toString(16)
    .padStart(8, '0');
}

// A new id: a prefix and a random part. Ids never come from timestamps.
export function newId(prefix: string): string {
  return `${prefix}-${randomIdPart()}`;
}

// Every node and edge id in a graph, clusters' inner graphs included. Ids are unique across the whole document.
export function idsOf(graph: GraphRecord): Set<string> {
  const ids = new Set<string>();
  const walk = (level: GraphRecord) => {
    for (const node of level.nodes) {
      ids.add(node.id);
      const inner = node.data?.graph;
      if (isGraphRecord(inner)) walk(inner);
    }
    for (const edge of level.edges) ids.add(edge.id);
  };
  walk(graph);
  return ids;
}

function invalid(message: string): Fault {
  return new Fault('document.invalid', message);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

// Checks a parsed document and returns its graph. Node kinds are not checked here: an unknown kind is kept and fails
// when the graph runs, so an older app does not lose what it does not understand.
export function readGraph(raw: unknown): GraphRecord | Fault {
  if (!isObject(raw)) return invalid('不是有效的 work-graph 文件');
  if (raw.format !== FORMAT_NAME || raw.version !== FORMAT_VERSION) {
    return new Fault('document.version', `不支持的文件格式或版本，当前支持的版本是 ${FORMAT_VERSION}`);
  }
  return checkLevel(raw, new Set<string>());
}

// One graph level: its nodes, then its edges, which must name nodes of the same level.
function checkLevel(raw: Record<string, unknown>, seen: Set<string>): GraphRecord | Fault {
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return invalid('节点和连线必须是数组');
  const nodes: NodeRecord[] = [];
  for (const item of raw.nodes) {
    const node = checkNode(item, seen);
    if (node instanceof Fault) return node;
    nodes.push(node);
  }
  const here = new Set(nodes.map((n) => n.id));
  const edges: EdgeRecord[] = [];
  for (const item of raw.edges) {
    const edge = checkEdge(item, here, seen);
    if (edge instanceof Fault) return edge;
    edges.push(edge);
  }
  return { nodes, edges };
}

function checkNode(item: unknown, seen: Set<string>): NodeRecord | Fault {
  if (!isObject(item) || typeof item.id !== 'string' || item.id === '' || typeof item.type !== 'string') {
    return invalid('节点需要 id 和 type');
  }
  if (seen.has(item.id)) return invalid(`节点 id 重复：${item.id}`);
  seen.add(item.id);
  // A graph file does not store positions (they live in the layout file), so a node may have none.
  const position = item.position;
  if (position !== undefined && (!isObject(position) || !isFiniteNumber(position.x) || !isFiniteNumber(position.y))) {
    return invalid(`节点的位置无效：${item.id}`);
  }
  const data = item.data === undefined ? {} : item.data;
  if (!isObject(data)) return invalid(`节点的数据无效：${item.id}`);
  if (data.graph === undefined) return { ...item, data } as NodeRecord;
  if (!isObject(data.graph)) return invalid(`节点的内部图无效：${item.id}`);
  const inner = checkLevel(data.graph, seen);
  if (inner instanceof Fault) return inner;
  return { ...item, data: { ...data, graph: inner } } as unknown as NodeRecord;
}

function checkEdge(item: unknown, here: Set<string>, seen: Set<string>): EdgeRecord | Fault {
  if (!isObject(item) || typeof item.id !== 'string' || typeof item.source !== 'string' || typeof item.target !== 'string') {
    return invalid('连线需要 id、source 和 target');
  }
  if (seen.has(item.id)) return invalid(`连线 id 重复：${item.id}`);
  seen.add(item.id);
  if (!here.has(item.source) || !here.has(item.target)) return invalid(`连线引用了不存在的节点：${item.id}`);
  return item as unknown as EdgeRecord;
}
