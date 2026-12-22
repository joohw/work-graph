import type { Edge, Node } from '@xyflow/react';
import { newId } from '../../engine/document';
import { groupNodes, ungroupNode } from '../../engine/structure';
import { Fault } from '../../engine/types';
import { resetInputs } from '../calc/calc';
import { CLUSTER, clusterPorts, type ClusterPort } from './boundary';
import type { GraphDocument } from './store';

// The graph inside a cluster has the same shape as a document: nodes and edges. Its ports are its boundary nodes.
interface Level {
  nodes: Node[];
  edges: Edge[];
}

export type Edit = { ok: true; doc: GraphDocument } | { ok: false; message: string };

const MIN_HEIGHT = 40;
const PORT_ROW = 20;

function levelOf(doc: Pick<GraphDocument, 'nodes' | 'edges'>): Level {
  return { nodes: doc.nodes, edges: doc.edges };
}

// The inside of a cluster, or undefined when the data has none (a cluster from before it held its inside).
function graphOf(data: Record<string, unknown> | undefined): Level | undefined {
  const graph = data?.graph as Partial<Level> | undefined;
  return Array.isArray(graph?.nodes) && Array.isArray(graph?.edges) ? (graph as Level) : undefined;
}

function insideOf(data: Record<string, unknown> | undefined): Level {
  return graphOf(data) ?? { nodes: [], edges: [] };
}

// Drawn as one compact node; its height grows with the number of ports on the busier side.
export function clusterHeight(ports: ClusterPort[]): number {
  const inputs = ports.filter((p) => p.direction === 'in').length;
  const outputs = ports.filter((p) => p.direction === 'out').length;
  return Math.max(MIN_HEIGHT, Math.max(inputs, outputs) * PORT_ROW + 12);
}

// Groups the selected nodes into one cluster, which becomes the only selected node.
export function groupDocument(doc: GraphDocument, ids: string[], label: string): Edit {
  const clusterId = newId('cluster');
  const result = groupNodes<Node, Edge>(levelOf(doc), ids, { clusterId, label });
  if (result instanceof Fault) return { ok: false, message: result.message };
  const nodes = result.nodes.map((n): Node => {
    if (n.id !== clusterId) return { ...n, selected: false };
    const inside = insideOf(n.data);
    const graph = { nodes: inside.nodes.map((m) => ({ ...m, selected: false })), edges: inside.edges };
    return { ...n, selected: true, data: { ...n.data, graph } };
  });
  return { ok: true, doc: { ...doc, nodes, edges: result.edges } };
}

export function ungroupDocument(doc: GraphDocument, clusterId: string): Edit {
  const result = ungroupNode<Node, Edge>(levelOf(doc), clusterId);
  if (result instanceof Fault) return { ok: false, message: result.message };
  return { ok: true, doc: { ...doc, nodes: result.nodes.map((n) => ({ ...n, selected: false })), edges: result.edges } };
}

// A scope is the list of clusters the canvas has opened, outermost first. Empty means the top graph.
// The longest prefix that still names clusters is kept: a cluster removed elsewhere closes the scopes inside it.
export function validScope(doc: GraphDocument, scope: readonly string[]): string[] {
  const valid: string[] = [];
  let level = levelOf(doc);
  for (const id of scope) {
    const node = level.nodes.find((n) => n.id === id && n.type === CLUSTER);
    if (!node) break;
    valid.push(id);
    level = insideOf(node.data);
  }
  return valid;
}

function levelAt(level: Level, scope: readonly string[]): Level {
  return scope.reduce<Level>((current, id) => insideOf(current.nodes.find((n) => n.id === id)?.data), level);
}

function writeLevel(level: Level, scope: readonly string[], edited: Level): Level {
  if (scope.length === 0) return edited;
  const [id, ...rest] = scope;
  const child = insideOf(level.nodes.find((n) => n.id === id)?.data);
  const nodes = level.nodes.map((n) =>
    n.id === id ? { ...n, data: { ...n.data, graph: writeLevel(child, rest, edited) } } : n,
  );
  return { ...level, nodes };
}

// The document as the canvas shows it at a scope: the open graph's nodes and edges.
export function docAt(doc: GraphDocument, scope: readonly string[]): GraphDocument {
  return { ...doc, ...levelAt(levelOf(doc), scope) };
}

// Writes an edited open graph back into the document, inside the cluster that the scope names.
export function writeAt(doc: GraphDocument, scope: readonly string[], edited: GraphDocument): GraphDocument {
  return { ...doc, ...writeLevel(levelOf(doc), scope, levelOf(edited)) };
}

// The clusters along a scope, for the path shown on the canvas.
export function scopeTrail(doc: GraphDocument, scope: readonly string[]): { id: string; label: string }[] {
  const trail: { id: string; label: string }[] = [];
  let level = levelOf(doc);
  for (const id of scope) {
    const node = level.nodes.find((n) => n.id === id);
    trail.push({ id, label: String(node?.data?.label ?? 'Cluster') });
    level = insideOf(node?.data);
  }
  return trail;
}

// Results are keyed by path: "c1/f" is node f inside cluster c1, and "c1/f:out" is a port of it. A key belongs to
// the open scope when it names a node directly inside it; the returned key is the part after the scope's prefix.
// Keys of nodes deeper down belong to deeper scopes.
function localKey(key: string, scope: readonly string[]): string | undefined {
  const prefix = scope.map((id) => `${id}/`).join('');
  if (!key.startsWith(prefix)) return undefined;
  const rest = key.slice(prefix.length);
  return rest.includes('/') ? undefined : rest;
}

export function localKeys(keys: Iterable<string>, scope: readonly string[]): string[] {
  return [...keys].flatMap((key) => {
    const local = localKey(key, scope);
    return local === undefined ? [] : [local];
  });
}

export function localRecord<T>(record: Record<string, T>, scope: readonly string[]): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    const local = localKey(key, scope);
    if (local !== undefined) out[local] = value;
  }
  return out;
}

// Every node of the document, clusters' inner nodes included, with the path key that results use.
export function nodePaths(doc: GraphDocument): { key: string; node: Node }[] {
  return pathsIn(doc.nodes, '');
}

function pathsIn(nodes: Node[], prefix: string): { key: string; node: Node }[] {
  return nodes.flatMap((node) => {
    const key = `${prefix}${node.id}`;
    const inside = node.type === CLUSTER ? graphOf(node.data) : undefined;
    return [{ key, node }, ...(inside ? pathsIn(inside.nodes, `${key}/`) : [])];
  });
}

// Resets every input node (数字, 文本), including those inside clusters.
export function resetDocument(doc: GraphDocument): GraphDocument {
  return { ...doc, nodes: resetLevelInputs(doc.nodes) };
}

function resetLevelInputs(nodes: Node[]): Node[] {
  return resetInputs(
    nodes.map((n): Node => {
      const inside = graphOf(n.data);
      if (n.type !== CLUSTER || !inside) return n;
      return { ...n, data: { ...n.data, graph: { ...inside, nodes: resetLevelInputs(inside.nodes) } } };
    }),
  );
}
