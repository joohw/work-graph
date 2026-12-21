import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  ReactFlow,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ClusterDialog } from './ClusterDialog';
import { BoundaryNode } from './BoundaryNode';
import { ClusterNode } from './ClusterNode';
import { BOUNDARY_IN, BOUNDARY_OUT, createCluster, dissolveCluster, type ClusterData } from './graph/cluster';
import { initialDocument, useSharedDocument, type GraphDocument } from './graph/store';

const nodeTypes = { cluster: ClusterNode, [BOUNDARY_IN]: BoundaryNode, [BOUNDARY_OUT]: BoundaryNode };

export function App() {
  const [doc, setDoc] = useSharedDocument(initialDocument);
  const [openClusterId, setOpenClusterId] = useState<string | null>(null);

  // Hidden members are kept in the document; edges touching them are hidden too.
  const { nodes, edges } = useMemo(() => {
    const hiddenIds = new Set(doc.nodes.filter((n) => n.hidden).map((n) => n.id));
    return {
      nodes: doc.nodes,
      edges: doc.edges.map((e) => ({ ...e, hidden: hiddenIds.has(e.source) || hiddenIds.has(e.target) })),
    };
  }, [doc]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) =>
      setDoc((d) => {
        // Deleting a cluster dissolves it first, so its members and boundary edges are kept.
        const removed = changes.flatMap((c) =>
          c.type === 'remove' && d.nodes.some((n) => n.id === c.id && n.type === 'cluster') ? [c.id] : [],
        );
        let base: GraphDocument = d;
        for (const id of removed) base = dissolveCluster(base, id);
        const rest = changes.filter((c) => !(c.type === 'remove' && removed.includes(c.id)));

        let nodes = applyNodeChanges(rest, base.nodes);
        // Dragging a cluster moves its hidden members by the same offset.
        for (const c of rest) {
          if (c.type !== 'position' || !c.position) continue;
          const before = base.nodes.find((n) => n.id === c.id);
          if (!before || before.type !== 'cluster') continue;
          const members = (before.data as Partial<ClusterData>).members ?? [];
          const dx = c.position.x - before.position.x;
          const dy = c.position.y - before.position.y;
          if (dx === 0 && dy === 0) continue;
          nodes = nodes.map((n) =>
            members.includes(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n,
          );
        }
        return { ...base, nodes };
      }),
    [setDoc],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => setDoc((d) => ({ ...d, edges: applyEdgeChanges(changes, d.edges) })),
    [setDoc],
  );

  const onConnect = useCallback(
    (connection: Connection) => setDoc((d) => ({ ...d, edges: addEdge(connection, d.edges) })),
    [setDoc],
  );

  const cluster = useCallback(() => {
    setDoc((d) => {
      const ids = d.nodes.filter((n) => n.selected).map((n) => n.id);
      return createCluster(d, ids, `cluster-${Date.now()}`, 'Cluster');
    });
  }, [setDoc]);

  const uncluster = useCallback(() => {
    setDoc((d) => d.nodes.reduce((acc, n) => (n.selected && n.type === 'cluster' ? dissolveCluster(acc, n.id) : acc), d));
  }, [setDoc]);

  const addPlaceholder = useCallback((type: typeof BOUNDARY_IN | typeof BOUNDARY_OUT) => {
    setDoc((d) => ({
      ...d,
      nodes: [
        ...d.nodes,
        {
          id: `${type}-${Date.now()}`,
          type,
          position: { x: 0, y: 240 },
          data: { label: type === BOUNDARY_IN ? '入口' : '出口' },
        },
      ],
    }));
  }, [setDoc]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'g') return;
      event.preventDefault();
      if (event.shiftKey) uncluster();
      else cluster();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cluster, uncluster]);

  const onNodeDoubleClick = useCallback((_: unknown, node: Node) => {
    if (node.type === 'cluster') setOpenClusterId(node.id);
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        <strong>work-graph</strong>
        <div className="toolbar">
          <button type="button" onClick={cluster}>打组 Ctrl+G</button>
          <button type="button" onClick={uncluster}>拆散 Ctrl+Shift+G</button>
          <button type="button" onClick={() => addPlaceholder(BOUNDARY_IN)}>+ 入口</button>
          <button type="button" onClick={() => addPlaceholder(BOUNDARY_OUT)}>+ 出口</button>
        </div>
      </header>
      <main className="canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeDoubleClick={onNodeDoubleClick}
          selectionOnDrag
          panOnDrag={[1, 2]}
          fitView
        >
          <Background />
          <Controls />
        </ReactFlow>
      </main>
      {openClusterId && (
        <ClusterDialog doc={doc} clusterId={openClusterId} onClose={() => setOpenClusterId(null)} />
      )}
    </div>
  );
}
