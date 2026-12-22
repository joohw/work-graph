import { Fault, messageOf, type GraphRecord, type Host, type NodeRecord } from './types';

export const MAX_MODULE_DEPTH = 8;

// The graph a block runs. `modulePath` is set when the graph is a module file.
export interface Block {
  graph: GraphRecord;
  modulePath?: string;
}

export function isGraphRecord(v: unknown): v is GraphRecord {
  if (typeof v !== 'object' || v === null) return false;
  const g = v as { nodes?: unknown; edges?: unknown };
  return Array.isArray(g.nodes) && Array.isArray(g.edges);
}

// The graph a block runs. A cluster carries it in its data; a module reference loads its file.
// `modules` is the chain of module files leading to this block, to cut reference cycles.
export function resolveBlock(node: NodeRecord, host: Host, modules: readonly string[]): Block | Fault {
  const data = node.data ?? {};
  if (node.type === 'cluster') {
    if (!isGraphRecord(data.graph)) return new Fault('document.invalid', '集群缺少内部图，请拆散后重新打组');
    return { graph: data.graph };
  }
  const modulePath = typeof data.path === 'string' ? data.path : '';
  if (!modulePath) return new Fault('module.missing', '子图没有选择目标图');
  if (modules.includes(modulePath)) return new Fault('module.cycle', `子图循环引用：${modulePath}`);
  if (modules.length >= MAX_MODULE_DEPTH) return new Fault('module.depth', '子图嵌套太深');
  let graph: unknown;
  try {
    graph = host.readModule(modulePath);
  } catch (err) {
    return new Fault('module.unreadable', messageOf(err));
  }
  if (!isGraphRecord(graph)) return new Fault('document.invalid', `${modulePath} 不是有效的图`);
  return { graph, modulePath };
}
